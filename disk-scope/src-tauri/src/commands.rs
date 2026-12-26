// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

use crate::engine;
use crate::models::*;
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

/// Drive to scan after an elevated restart (consumed once)
pub struct PendingScan(pub std::sync::Mutex<Option<String>>);

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

fn snapshot_dir() -> PathBuf {
    let p = std::env::temp_dir().join("diskscope-snapshots");
    if !p.exists() { let _ = fs::create_dir_all(&p); }
    p
}

#[tauri::command]
pub fn health() -> serde_json::Value {
    serde_json::json!({ "ok": true, "version": "0.3.0", "engine": "rust-mft" })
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
#[tauri::command]
pub fn restart_as_admin(drive: String) -> Result<(), String> {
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
    engine::scan(
        &drive,
        max_depth.unwrap_or(7),
        max_files.unwrap_or(500_000),
        max_children.unwrap_or(150),
    )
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
pub fn save_snapshot(name: String, result: ScanResult) -> String {
    let id = format!("{}-{}", now_ms(), rand_suffix());
    let snap = Snapshot {
        id: id.clone(), name, created_at: now_ms(),
        drive: Some(result.meta.drive.clone()), result,
    };
    let path = snapshot_dir().join(format!("{}.json", id));
    if let Ok(s) = serde_json::to_string(&snap) {
        let _ = fs::write(path, s);
    }
    id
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

#[tauri::command]
fn diff_results(before: &ScanResult, after: &ScanResult) -> Vec<DiffEntry> {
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
        let delta = a as i64 - b as i64;
        if delta == 0 { continue }
        let kind = if b == 0 { "added" } else if a == 0 { "removed" }
                   else if delta > 0 { "grown" } else { "shrunk" };
        out.push(DiffEntry {
            path: k.clone(),
            name: k.split('\\').last().unwrap_or(k).to_string(),
            kind: kind.into(), delta, before: b, after: a,
        });
    }
    // Total-level change (the tree may be pruned, but meta still reflects real usage)
    let mb = before.meta.total_bytes;
    let ma = after.meta.total_bytes;
    let td = ma as i64 - mb as i64;
    if td != 0 && !out.iter().any(|e| e.name == "Total usage") {
        out.push(DiffEntry {
            path: before.meta.drive.clone(),
            name: "Total usage".into(),
            kind: if td > 0 { "grown" } else { "shrunk" }.into(),
            delta: td, before: mb, after: ma,
        });
    }
    out.sort_by(|a, b| (b.delta.abs()).cmp(&(a.delta.abs())));
    out.truncate(300);
    out
}

#[tauri::command]
pub fn compare_snapshot(a: String, current: Option<ScanResult>) -> Vec<DiffEntry> {
    let snap = match load_snapshot(a) { Ok(s) => s, Err(_) => return Vec::new() };
    let target = match current { Some(c) => c, None => return Vec::new() };
    diff_results(&snap.result, &target)
}

/// Compare snapshot A vs snapshot B
#[tauri::command]
pub fn compare_snapshots(a: String, b: String) -> Vec<DiffEntry> {
    let sa = match load_snapshot(a) { Ok(s) => s, Err(_) => return Vec::new() };
    let sb = match load_snapshot(b) { Ok(s) => s, Err(_) => return Vec::new() };
    diff_results(&sa.result, &sb.result)
}

#[tauri::command]
pub fn cleanup_demo(paths: Vec<String>, bytes: u64) -> String {
    format!("Prototype demo: generated cleanup list with {} items, estimated {} bytes to free (no real deletion performed)", paths.len(), bytes)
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

/// Generate an HTML report (self-contained; frontend exports file or prints to PDF)
#[tauri::command]
pub fn generate_html_report(result: ScanResult, diff: Option<Vec<DiffEntry>>) -> String {
    crate::report::generate_html(&result, diff.as_deref())
}

/// Generate a CSV file listing
#[tauri::command]
pub fn generate_csv_report(result: ScanResult) -> String {
    crate::report::generate_csv(&result)
}

/// Exact content-hash dedupe (SHA-256, streaming file reads)
#[tauri::command]
pub fn hash_duplicates(candidates: Vec<DuplicateGroup>) -> crate::hash::HashResult {
    crate::hash::hash_duplicates(candidates)
}

fn rand_suffix() -> String {
    let n = now_ms() % 100000;
    format!("{:05x}", n)
}

/// Configure scheduled scans (enable / disable)
#[tauri::command]
pub fn configure_schedule(app: tauri::AppHandle, config: ScheduleConfig) -> bool {
    if config.enabled {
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
