// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

use crate::engine;
use crate::models::*;
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

/// Drive to scan after an elevated restart (consumed once)
pub struct PendingScan(pub std::sync::Mutex<Option<String>>);

/// Drive roots authorized by an actual scan; used to bound file-hash reads.
static SCANNED_ROOTS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn scanned_roots() -> &'static Mutex<HashSet<String>> {
    SCANNED_ROOTS.get_or_init(|| Mutex::new(HashSet::new()))
}

pub(crate) fn authorize_drive(drive: &str) {
    if let Ok(d) = validate_drive(drive) {
        if let Ok(mut set) = scanned_roots().lock() {
            set.insert(format!("{}\\", d.to_ascii_lowercase()));
        }
    }
}

pub(crate) fn is_authorized_file(path: &str) -> bool {
    // Reuse the cleanup safety boundary: normalized local path, no protected system
    // directories, no junction/symlink components, no 8.3 short-name aliases.
    let safe = match crate::cleanup::is_safe_to_delete(path) {
        Ok(p) => p,
        Err(_) => return false,
    };
    let lower = safe.to_string_lossy().to_lowercase().replace('/', "\\");
    scanned_roots().lock().ok()
        .map(|set| set.iter().any(|root| lower.starts_with(root.as_str())))
        .unwrap_or(false)
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

/// Persist snapshots under %APPDATA%\DiskScope\snapshots (not %TEMP%, which gets cleaned).
/// Copies legacy snapshots from %TEMP%\diskscope-snapshots once so existing libraries survive.
pub(crate) fn snapshot_dir() -> PathBuf {
    let dir = std::env::var("APPDATA")
        .map(|p| PathBuf::from(p).join("DiskScope").join("snapshots"))
        .unwrap_or_else(|_| std::env::temp_dir().join("diskscope-snapshots"));
    let _ = fs::create_dir_all(&dir);
    let legacy = std::env::temp_dir().join("diskscope-snapshots");
    if legacy != dir {
        if let Ok(entries) = fs::read_dir(&legacy) {
            for e in entries.flatten() {
                let p = e.path();
                if p.extension().map(|x| x == "json").unwrap_or(false) {
                    if let Some(name) = p.file_name() {
                        let target = dir.join(name);
                        if !target.exists() { let _ = fs::copy(&p, &target); }
                    }
                }
            }
        }
    }
    dir
}

#[tauri::command]
pub fn health() -> serde_json::Value {
    serde_json::json!({ "ok": true, "version": env!("CARGO_PKG_VERSION"), "engine": "rust-mft" })
}

/// Check whether the current process runs as administrator (used by UI to indicate whether MFT fast scan is available)
#[tauri::command]
pub fn is_admin() -> bool {
    #[cfg(windows)]
    unsafe {
        windows::Win32::UI::Shell::IsUserAnAdmin().as_bool()
    }
    #[cfg(not(windows))]
    false
}

/// Retrieve the pending drive passed on elevated restart (consumed once)
#[tauri::command]
pub fn get_pending_scan(state: State<'_, PendingScan>) -> Option<String> {
    state.0.lock().ok().and_then(|mut g| g.take())
}

/// Restart self as administrator and automatically scan the specified drive
/// Triggers one system UAC prompt; on success the current process exits and the elevated process takes over
/// Validate a drive letter argument (e.g. "C:" or "C:\") before passing it to a shell command.
fn validate_drive(drive: &str) -> Result<String, String> {
    let b = drive.trim().as_bytes();
    if b.len() == 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
        return Ok(format!("{}:", (b[0] as char).to_ascii_uppercase()));
    }
    Err("Invalid drive letter (expected e.g. C:)".into())
}

#[tauri::command]
pub fn restart_as_admin(drive: String) -> Result<(), String> {
    let drive = validate_drive(&drive)?;
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let exe = std::env::current_exe().map_err(|e| format!("Failed to locate exe path: {}", e))?;
        let exe_path = exe.to_string_lossy().into_owned();
        let params = format!("--scan {}", drive);

        let wop: Vec<u16> = "runas".encode_utf16().chain(std::iter::once(0)).collect();
        let wfile: Vec<u16> = exe_path.encode_utf16().chain(std::iter::once(0)).collect();
        let wparam: Vec<u16> = params.encode_utf16().chain(std::iter::once(0)).collect();

        let ret = unsafe {
            ShellExecuteW(
                None,
                PCWSTR(wop.as_ptr()),
                PCWSTR(wfile.as_ptr()),
                PCWSTR(wparam.as_ptr()),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (ret.0 as isize) <= 32 {
            return Err(format!("Elevated launch failed (code {})", ret.0 as isize));
        }
        // Elevated process started; exit the current non-admin process
        std::process::exit(0);
    }
    #[cfg(not(windows))]
    {
        let _ = drive;
        Err("Administrator elevation is only supported on Windows".into())
    }
}

#[tauri::command]
pub fn list_drives() -> Vec<DriveInfo> {
    engine::list_drives()
}

#[tauri::command]
pub fn scan_drive(drive: String, max_depth: Option<usize>, max_files: Option<usize>, max_children: Option<usize>) -> ScanResult {
    let res = engine::scan(
        &drive,
        max_depth.unwrap_or(7),
        max_files.unwrap_or(500_000),
        max_children.unwrap_or(150),
    );
    if res.meta.drive.len() >= 2 {
        authorize_drive(&res.meta.drive);
    }
    res
}

#[tauri::command]
pub fn list_snapshots() -> Vec<Snapshot> {
    let dir = snapshot_dir();
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for e in entries.flatten() {
            let p = e.path();
            if p.extension().map(|x| x == "json").unwrap_or(false) {
                if let Ok(s) = fs::read_to_string(&p) {
                    if let Ok(snap) = serde_json::from_str::<Snapshot>(&s) {
                        out.push(snap);
                    }
                }
            }
        }
    }
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    out
}

#[tauri::command]
pub fn save_snapshot(name: String, result: ScanResult) -> Result<String, String> {
    let id = format!("{}-{}", now_ms(), rand_suffix());
    let snap = Snapshot {
        id: id.clone(), name, created_at: now_ms(),
        drive: Some(result.meta.drive.clone()), result,
    };
    let path = snapshot_dir().join(format!("{}.json", id));
    let s = serde_json::to_string(&snap).map_err(|e| format!("Failed to serialize snapshot: {}", e))?;
    fs::write(path, s).map_err(|e| format!("Failed to save snapshot: {}", e))?;
    Ok(id)
}

#[tauri::command]
pub fn load_snapshot(id: String) -> Result<Snapshot, String> {
    let clean: String = id.chars().filter(|c| c.is_alphanumeric() || *c == '-').collect();
    let path = snapshot_dir().join(format!("{}.json", clean));
    let s = fs::read_to_string(path).map_err(|e| format!("Snapshot not found: {}", e))?;
    serde_json::from_str(&s).map_err(|e| format!("Failed to parse snapshot: {}", e))
}

/// Delete a snapshot (ID whitelist sanitization; only deletes .json in our own directory)
#[tauri::command]
pub fn delete_snapshot(id: String) -> Result<bool, String> {
    let clean: String = id.chars().filter(|c| c.is_alphanumeric() || *c == '-').collect();
    if clean.is_empty() { return Err("Invalid snapshot ID".into()) }
    let path = snapshot_dir().join(format!("{}.json", clean));
    if !path.exists() { return Ok(false) }
    fs::remove_file(path).map_err(|e| format!("Delete failed: {}", e))?;
    Ok(true)
}

fn node_display_name(path: &str) -> String {
    let trimmed = path.trim_end_matches('\\');
    let name = trimmed.rsplit('\\').next().unwrap_or(trimmed);
    if name.is_empty() { path.to_string() } else { name.to_string() }
}

pub(crate) fn diff_results(before: &ScanResult, after: &ScanResult) -> Result<Vec<DiffEntry>, String> {
    if !before.meta.drive.eq_ignore_ascii_case(&after.meta.drive) {
        return Err(format!("Cannot compare snapshots from different drives ({} vs {})",
            before.meta.drive, after.meta.drive));
    }
    fn flatten(n: &FileNode, m: &mut std::collections::HashMap<String, u64>) {
        m.insert(n.path.clone(), n.total);
        if let Some(ref kids) = n.children { for c in kids { flatten(c, m) } }
    }
    let mut before_map = std::collections::HashMap::new();
    let mut after_map = std::collections::HashMap::new();
    flatten(&before.root, &mut before_map);
    flatten(&after.root, &mut after_map);

    let mut keys: Vec<&String> = before_map.keys().chain(after_map.keys()).collect();
    keys.sort(); keys.dedup();
    let mut out = Vec::new();
    for k in keys {
        let b = *before_map.get(k).unwrap_or(&0);
        let a = *after_map.get(k).unwrap_or(&0);
        let delta = (a as i128 - b as i128).clamp(i64::MIN as i128, i64::MAX as i128) as i64;
        if delta == 0 { continue }
        let kind = if b == 0 { "added" } else if a == 0 { "removed" }
                   else if delta > 0 { "grown" } else { "shrunk" };
        out.push(DiffEntry {
            path: k.clone(),
            name: node_display_name(k),
            kind: kind.into(), delta, before: b, after: a,
        });
    }
    // Total-level change: only when meta.totalBytes differs from the root node total
    // (the tree may be pruned), using a dedicated key to avoid duplicate rows.
    let mb = before.meta.total_bytes;
    let ma = after.meta.total_bytes;
    let td = (ma as i128 - mb as i128).clamp(i64::MIN as i128, i64::MAX as i128) as i64;
    if td != 0 && (mb != before.root.total || ma != after.root.total)
        && !out.iter().any(|e| e.path == "__total_usage__")
    {
        out.push(DiffEntry {
            path: "__total_usage__".into(),
            name: "Total usage".into(),
            kind: if td > 0 { "grown" } else { "shrunk" }.into(),
            delta: td, before: mb, after: ma,
        });
    }
    out.sort_by(|a, b| (b.delta.unsigned_abs()).cmp(&(a.delta.unsigned_abs())));
    out.truncate(300);
    Ok(out)
}

#[tauri::command]
pub fn compare_snapshot(a: String, current: Option<ScanResult>) -> Result<Vec<DiffEntry>, String> {
    let snap = load_snapshot(a)?;
    let target = current.ok_or_else(|| "Missing current scan result".to_string())?;
    diff_results(&snap.result, &target)
}

/// Compare snapshot A vs snapshot B
#[tauri::command]
pub fn compare_snapshots(a: String, b: String) -> Result<Vec<DiffEntry>, String> {
    let sa = load_snapshot(a)?;
    let sb = load_snapshot(b)?;
    diff_results(&sa.result, &sb.result)
}

/// Real cleanup: move to the Recycle Bin and return per-item results
#[tauri::command]
pub fn cleanup_files(paths: Vec<String>) -> CleanupResult {
    crate::cleanup::cleanup(paths)
}

/// Double-click to open a file: launch with the system default association (verb=NULL, no elevation, no command execution)
#[tauri::command]
pub fn open_file(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let p = std::path::Path::new(&path);
        if !p.is_file() {
            return Err("File does not exist or is not a regular file".into());
        }
        let wpath: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
        let ret = unsafe {
            ShellExecuteW(
                None,
                PCWSTR::null(),           // default "open" verb, uses system file association
                PCWSTR(wpath.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (ret.0 as isize) <= 32 {
            return Err(format!("Unable to open file (system code {})", ret.0 as isize));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Err("Windows only".into())
    }
}

/// Risk grading: safe / protected
#[tauri::command]
pub fn check_risk(path: String) -> String {
    crate::cleanup::risk_level(&path).to_string()
}

/// Exact content-hash dedupe (SHA-256, streaming file reads)
#[tauri::command]
pub fn hash_duplicates(candidates: Vec<DuplicateGroup>) -> crate::hash::HashResult {
    // Only hash files under drives that were actually scanned and pass the safety boundary.
    let filtered: Vec<DuplicateGroup> = candidates.into_iter().filter_map(|mut g| {
        g.files.retain(|p| is_authorized_file(p));
        if g.files.len() >= 2 { Some(g) } else { None }
    }).collect();
    crate::hash::hash_duplicates(filtered)
}

fn rand_suffix() -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().subsec_nanos();
    format!("{:08x}-{:x}", nanos, std::process::id())
}

/// Configure scheduled scans (enable / disable)
#[tauri::command]
pub fn configure_schedule(app: tauri::AppHandle, config: ScheduleConfig) -> bool {
    if config.enabled {
        if validate_drive(&config.drive).is_err() {
            crate::schedule::stop();
            return false;
        }
        crate::schedule::start(app, config);
    } else {
        crate::schedule::stop();
    }
    crate::schedule::is_running()
}

/// Query whether the scheduler is running
#[tauri::command]
pub fn schedule_status() -> bool {
    crate::schedule::is_running()
}
