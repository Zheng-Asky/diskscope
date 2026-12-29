// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

//! Persistent, append-only cleanup audit log and in-session undo stack.
//! Each cleanup batch writes one JSONL record under %APPDATA%\DiskScope\cleanup-log.jsonl,
//! so cleanup actions and undos remain auditable across application restarts.
use crate::models::CleanupItemResult;
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_LOG_ENTRIES: usize = 500;
static AUDIT_ENABLED: AtomicBool = AtomicBool::new(true);

pub fn set_enabled(enabled: bool) { AUDIT_ENABLED.store(enabled, Ordering::Relaxed); }
pub fn is_enabled() -> bool { AUDIT_ENABLED.load(Ordering::Relaxed) }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupLogEntry {
    pub id: String,
    pub at: u64,
    pub action: String, // "cleanup" | "undo"
    pub succeeded: usize,
    pub failed: usize,
    pub freed_bytes: u64,
    pub to_recycle_bin: bool,
    pub items: Vec<CleanupItemResult>,
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

fn rand_suffix() -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().subsec_nanos();
    format!("{:08x}-{:x}", nanos, std::process::id())
}

fn log_file() -> Result<PathBuf, String> {
    let dir = std::env::var("APPDATA")
        .map(|p| PathBuf::from(p).join("DiskScope"))
        .unwrap_or_else(|_| std::env::temp_dir().join("diskscope-audit"));
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Cannot create audit directory {}: {}", dir.display(), e))?;
    Ok(dir.join("cleanup-log.jsonl"))
}

fn read_entries() -> Vec<CleanupLogEntry> {
    let Ok(path) = log_file() else { return Vec::new() };
    let Ok(content) = fs::read_to_string(path) else { return Vec::new() };
    content.lines().filter_map(|line| serde_json::from_str::<CleanupLogEntry>(line).ok()).collect()
}

/// Append one audit record and cap the file at MAX_LOG_ENTRIES lines.
pub fn append(action: &str, succeeded: usize, failed: usize, freed_bytes: u64,
              to_recycle_bin: bool, items: Vec<CleanupItemResult>) -> Result<CleanupLogEntry, String> {
    let entry = CleanupLogEntry {
        id: format!("{}-{}", now_ms(), rand_suffix()),
        at: now_ms(),
        action: action.into(),
        succeeded, failed, freed_bytes, to_recycle_bin, items,
    };
    let line = serde_json::to_string(&entry).map_err(|e| format!("Cannot serialize audit entry: {}", e))?;
    let path = log_file()?;
    let mut file = OpenOptions::new().create(true).append(true).open(&path)
        .map_err(|e| format!("Cannot open audit log: {}", e))?;
    writeln!(file, "{}", line).map_err(|e| format!("Cannot write audit log: {}", e))?;
    drop(file);

    // Keep the log bounded without rewriting on every append.
    let mut entries = read_entries();
    if entries.len() > MAX_LOG_ENTRIES {
        let excess = entries.len() - MAX_LOG_ENTRIES;
        let rest = entries.split_off(excess);
        let rebuilt = rest.iter().filter_map(|e| serde_json::to_string(e).ok())
            .collect::<Vec<_>>().join("\n");
        if fs::write(&path, format!("{}\n", rebuilt)).is_err() {
            eprintln!("[diskscope] Failed to trim audit log");
        }
    }
    Ok(entry)
}

pub fn read_all() -> Vec<CleanupLogEntry> {
    read_entries()
}

/// Successful paths of recent cleanup batches, newest last (current process only).
static UNDO_STACK: OnceLock<Mutex<Vec<Vec<String>>>> = OnceLock::new();

fn undo_stack() -> &'static Mutex<Vec<Vec<String>>> {
    UNDO_STACK.get_or_init(|| Mutex::new(Vec::new()))
}

pub fn push_undo(paths: Vec<String>) {
    if paths.is_empty() { return }
    if let Ok(mut stack) = undo_stack().lock() {
        stack.push(paths);
        if stack.len() > 20 { stack.remove(0); }
    }
}

pub fn undo_count() -> usize {
    undo_stack().lock().map(|s| s.len()).unwrap_or(0)
}

pub fn pop_undo() -> Option<Vec<String>> {
    undo_stack().lock().ok().and_then(|mut s| s.pop())
}

/// Read the original path stored in a Recycle Bin $I metadata file.
#[cfg(windows)]
fn recycle_original_path(meta: &std::path::Path) -> Option<String> {
    let data = fs::read(meta).ok()?;
    if data.len() < 28 { return None }
    let version = u64::from_le_bytes(data[0..8].try_into().ok()?);
    let utf16: &[u8] = if version == 2 {
        let chars = u32::from_le_bytes(data[24..28].try_into().ok()?) as usize;
        if chars == 0 || 28 + chars * 2 > data.len() { return None }
        &data[28..28 + chars * 2]
    } else {
        let end = (24 + 520).min(data.len());
        &data[24..end]
    };
    let units: Vec<u16> = utf16.chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    let s = String::from_utf16_lossy(&units);
    let s = s.trim_end_matches('\0').to_string();
    if s.is_empty() { None } else { Some(s) }
}

/// One Recycle Bin $I/$R pair whose original path matches a path from the last cleanup batch.
#[cfg(windows)]
struct RecycleMatch {
    meta_path: PathBuf,
    data_path: PathBuf,
    original_path: PathBuf,
}

/// Find $I/$R pairs in the Recycle Bin whose original path matches one of `targets`.
#[cfg(windows)]
fn matching_recycle_entries(targets: &std::collections::HashSet<String>) -> Vec<RecycleMatch> {
    let mut out = Vec::new();
    for c in b'A'..=b'Z' {
        let rb = PathBuf::from(format!("{}:\\$Recycle.Bin", c as char));
        let Ok(sids) = fs::read_dir(&rb) else { continue };
        for sid in sids.flatten() {
            let Ok(items) = fs::read_dir(sid.path()) else { continue };
            for item in items.flatten() {
                let name = item.file_name().to_string_lossy().into_owned();
                if let Some(suffix) = name.strip_prefix("$I") {
                    if let Some(orig) = recycle_original_path(&item.path()) {
                        if targets.contains(&orig.to_lowercase().replace('/', "\\")) {
                            let data_path = item.path().with_file_name(format!("$R{}", suffix));
                            if data_path.exists() {
                                out.push(RecycleMatch {
                                    meta_path: item.path(),
                                    data_path,
                                    original_path: PathBuf::from(orig),
                                });
                            }
                        }
                    }
                }
            }
        }
    }
    out
}

/// Restore the exact paths from the previous cleanup batch out of the Recycle Bin.
/// Each Recycle Bin item is a `$I` metadata file paired with a `$R` data file on the
/// same volume; renaming `$R` back to the original path and removing `$I` performs a
/// deterministic O(1) restore without COM enumeration of the entire Recycle Bin.
#[cfg(windows)]
pub fn undo_paths(paths: &[String]) -> Result<usize, String> {
    let targets: std::collections::HashSet<String> = paths.iter()
        .map(|p| p.to_lowercase().replace('/', "\\")).collect();
    let entries = matching_recycle_entries(&targets);
    if entries.is_empty() {
        return Err("No matching items found in the Recycle Bin; restore manually".into());
    }
    let mut restored = 0usize;
    let mut last_err = String::new();
    for entry in entries {
        if entry.original_path.exists() {
            last_err = format!("Target already exists: {}", entry.original_path.display());
            continue
        }
        match fs::rename(&entry.data_path, &entry.original_path) {
            Ok(()) => {
                let _ = fs::remove_file(&entry.meta_path);
                restored += 1;
            }
            Err(e) => { last_err = format!("Restore {}: {}", entry.original_path.display(), e) }
        }
    }
    if restored == 0 { Err(format!("Recycle Bin restore failed: {}; restore manually", last_err)) }
    else { Ok(restored) }
}

#[cfg(not(windows))]
pub fn undo_paths(_paths: &[String]) -> Result<usize, String> {
    Err("Session undo is only supported on Windows".into())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// $I metadata version 2 stores the original path as UTF-16LE after a 28-byte header.
    #[test]
    fn test_recycle_original_path_v2() {
        let orig = r"C:\Users\zheng\AppData\Local\Temp\test file.txt";
        let units: Vec<u16> = orig.encode_utf16().chain(std::iter::once(0)).collect();
        let mut data = vec![0u8; 28 + units.len() * 2];
        data[0..8].copy_from_slice(&2u64.to_le_bytes());
        data[24..28].copy_from_slice(&(units.len() as u32).to_le_bytes());
        for (i, u) in units.iter().enumerate() {
            data[28 + i * 2..30 + i * 2].copy_from_slice(&u.to_le_bytes());
        }
        let path = std::env::temp_dir().join(format!("diskscope-i-meta-{}.bin", std::process::id()));
        fs::write(&path, &data).unwrap();
        assert_eq!(recycle_original_path(&path).as_deref(), Some(orig));
        let _ = fs::remove_file(&path);
    }

    /// End-to-end check: delete a temp file to the Recycle Bin, then undo by original path.
    #[test]
    #[ignore = "interacts with the real Recycle Bin; run with cargo test -- --ignored"]
    fn test_recycle_bin_undo_roundtrip() {
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::{
            SHFileOperationW, SHFILEOPSTRUCTW, FO_DELETE, FOF_ALLOWUNDO,
            FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
        };
        let p = std::env::temp_dir().join(format!("diskscope-undo-test-{}.txt", std::process::id()));
        std::fs::write(&p, b"undo test").unwrap();
        let mut wide: Vec<u16> = p.to_string_lossy().encode_utf16().chain(std::iter::once(0)).collect();
        wide.push(0);
        let mut op = SHFILEOPSTRUCTW {
            hwnd: Default::default(), wFunc: FO_DELETE,
            pFrom: PCWSTR(wide.as_ptr()), pTo: PCWSTR::null(),
            fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI).0 as u16,
            fAnyOperationsAborted: Default::default(),
            hNameMappings: Default::default(),
            lpszProgressTitle: PCWSTR::null(),
        };
        assert_eq!(unsafe { SHFileOperationW(&mut op) }, 0);
        assert!(!p.exists());
        let res = undo_paths(&[p.to_string_lossy().into_owned()]);
        eprintln!("undo result: {:?}, restored: {}", res, p.exists());
        assert!(res.is_ok() && p.exists());
        let _ = std::fs::remove_file(&p);
    }
}
