// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

use crate::engine;
use crate::models::*;
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{Emitter, State};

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
    is_authorized_file_cached(path, &mut crate::cleanup::RiskCache::new())
}

pub(crate) fn is_authorized_file_cached(path: &str, cache: &mut crate::cleanup::RiskCache) -> bool {
    // Reuse the cleanup safety boundary: normalized local path, no protected system
    // directories, no junction/symlink components, no 8.3 short-name aliases.
    let safe = match crate::cleanup::is_safe_to_delete_cached(path, cache) {
        Ok(p) => p,
        Err(_) => return false,
    };
    let lower = safe.to_string_lossy().to_lowercase().replace('/', "\\");
    scanned_roots().lock().ok()
        .map(|set| set.iter().any(|root| lower.starts_with(root.as_str())))
        .unwrap_or(false)
}

/// Readable-metadata boundary for owner lookups: scanned roots plus registered
/// UNC/cloud sources (network/cloud stays read-only but owner metadata is safe to read).
pub(crate) fn is_readable_source(path: &str) -> bool {
    is_readable_source_with(path, &crate::settings::load())
}

/// Pure readability boundary against explicit settings (for batch owner resolution,
/// which loads settings once instead of re-reading the JSON file for every path).
pub(crate) fn is_readable_source_with(path: &str, settings: &crate::settings::AppSettings) -> bool {
    let lower = path.replace('/', "\\").to_ascii_lowercase();
    if lower.len() < 3 || (!lower.as_bytes()[0].is_ascii_alphabetic() && !lower.starts_with(r"\\")) {
        return false;
    }
    if scanned_roots().lock().ok()
        .map(|set| set.iter().any(|root| lower.starts_with(root.as_str())))
        .unwrap_or(false)
    {
        return true;
    }
    for r in settings.unc_roots.iter()
        .chain(settings.cloud_roots.iter())
        .map(|s| s.as_str())
        .chain(settings.mapped_network_drives.iter().map(|m| m.remote.as_str())) {
        let norm = crate::settings::normalize_unc_root(r)
            .or_else(|_| crate::settings::normalize_cloud_root(r));
        if let Ok(norm) = norm {
            let root = norm.to_ascii_lowercase();
            if lower == root || lower.starts_with(&format!("{}\\", root)) {
                return true;
            }
        }
    }
    false
}

/// Batch owner resolution for `owner:` queries (SID -> account cached process-wide).
#[tauri::command]
pub async fn resolve_owners(paths: Vec<String>) -> std::collections::HashMap<String, String> {
    tauri::async_runtime::spawn_blocking(move || resolve_owners_blocking(paths))
        .await.unwrap_or_default()
}

pub(crate) fn resolve_owners_blocking(paths: Vec<String>) -> std::collections::HashMap<String, String> {
    crate::owners::resolve_owners(paths.into_iter().take(10_000).collect())
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

/// Append a timestamped diagnostic line to %APPDATA%\DiskScope\debug.log (best-effort).
/// Receive lightweight UI trace lines from the frontend for scan troubleshooting.
#[tauri::command]
pub fn log_ui(msg: String) {
    debug_log(&format!("UI {}", msg));
}

pub(crate) fn debug_log(msg: &str) {
    static DEBUG_DIR_READY: OnceLock<bool> = OnceLock::new();
    if let Ok(appdata) = std::env::var("APPDATA") {
        let dir = std::path::PathBuf::from(appdata).join("DiskScope");
        // create_dir_all is a no-op only after repeated syscalls; remember success once.
        if *DEBUG_DIR_READY.get_or_init(|| fs::create_dir_all(&dir).is_ok()) {
            let line = format!("{} {}\n", now_ms(), msg);
            if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(dir.join("debug.log")) {
                use std::io::Write;
                let _ = f.write_all(line.as_bytes());
            }
        }
    }
}

/// Persist snapshots under %APPDATA%\DiskScope\snapshots (not %TEMP%, which gets cleaned).
/// Migrates legacy %TEMP%\diskscope-snapshots exactly once and removes copied originals so
/// deleted snapshots never reappear.
pub(crate) fn snapshot_dir() -> Result<PathBuf, String> {
    static LEGACY_MIGRATED: AtomicBool = AtomicBool::new(false);
    let dir = std::env::var("APPDATA")
        .map(|p| PathBuf::from(p).join("DiskScope").join("snapshots"))
        .unwrap_or_else(|_| std::env::temp_dir().join("diskscope-snapshots"));
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Cannot create snapshot directory {}: {}", dir.display(), e))?;
    let legacy = std::env::temp_dir().join("diskscope-snapshots");
    if legacy != dir && !LEGACY_MIGRATED.swap(true, Ordering::SeqCst) {
        if let Ok(entries) = fs::read_dir(&legacy) {
            for e in entries.flatten() {
                let p = e.path();
                if p.extension().map(|x| x == "json").unwrap_or(false) {
                    if let Some(name) = p.file_name() {
                        let target = dir.join(name);
                        if !target.exists() && fs::copy(&p, &target).is_ok() {
                            let _ = fs::remove_file(&p);
                        }
                    }
                }
            }
        }
    }
    Ok(dir)
}

#[tauri::command]
pub fn health() -> serde_json::Value {
    serde_json::json!({ "ok": true, "version": env!("CARGO_PKG_VERSION"), "engine": "rust-mft" })
}

/// Read-only disk identity and SMART failure prediction for local drives.
#[tauri::command]
pub async fn disk_health(drive: String) -> DiskHealth {
    let probe = drive.clone();
    tauri::async_runtime::spawn_blocking(move || crate::disk_health::query_drive_health(&probe))
        .await.unwrap_or_else(|_| DiskHealth {
            drive, vendor: String::new(), model: String::new(), firmware: String::new(),
            bus: String::new(), removable: false, smart_supported: false, smart_failing: false,
            temperature_c: None, status: "unsupported".into(),
        })
}

/// Check whether the current process runs as administrator (used by UI to indicate whether MFT fast scan is available)
#[tauri::command]
pub fn is_admin() -> bool {
    #[cfg(windows)]
    let admin = unsafe {
        use windows::Win32::Foundation::{CloseHandle, HANDLE};
        use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
        use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
        let mut token = HANDLE::default();
        let opened = OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_ok();
        let mut elevation = TOKEN_ELEVATION::default();
        let mut size = 0u32;
        let elevated = opened && GetTokenInformation(
            token, TokenElevation,
            Some(&mut elevation as *mut _ as *mut std::ffi::c_void),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32, &mut size,
        ).is_ok() && elevation.TokenIsElevated != 0;
        if opened { let _ = CloseHandle(token); }
        elevated
    };
    #[cfg(not(windows))]
    let admin = false;
    debug_log(&format!("is_admin -> {}", admin));
    admin
}

/// Retrieve the pending drive passed on elevated restart (consumed once)
#[tauri::command]
pub fn get_pending_scan(state: State<'_, PendingScan>) -> Option<String> {
    let pending = state.0.lock().ok().and_then(|mut g| g.take());
    debug_log(&format!("get_pending_scan -> {:?}", pending));
    pending
}

/// Restart self as administrator and automatically scan the specified drive
/// Triggers one system UAC prompt; on success the current process exits and the elevated process takes over
/// Validate a data source: local drive letter ("C:"), registered UNC share, or cloud folder.
/// Only local drive letters are accepted for elevated restart (`--scan`).
pub(crate) fn validate_drive(drive: &str) -> Result<String, String> {
    validate_drive_with(drive, &crate::settings::load())
}

/// Pure source validation against explicit settings (testable without touching global state).
pub(crate) fn validate_drive_with(drive: &str, settings: &crate::settings::AppSettings) -> Result<String, String> {
    let b = drive.trim().as_bytes();
    if b.len() == 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
        return Ok(format!("{}:", (b[0] as char).to_ascii_uppercase()));
    }
    let replaced = drive.trim().replace('/', "\\");
    let trimmed = replaced.trim_end_matches('\\');
    if trimmed.starts_with(r"\\") {
        if let Ok(norm) = crate::settings::normalize_unc_root(&trimmed) {
            // Return the registered spelling so scan results match list_drives exactly.
            if let Some(reg) = settings.unc_roots.iter().find_map(|r| {
                crate::settings::normalize_unc_root(r).ok().filter(|x| x.eq_ignore_ascii_case(&norm))
            }) {
                return Ok(reg);
            }
            // Mapped network drives discovered by the standard-privilege process remain
            // scannable via their UNC path after elevation.
            if let Some(m) = settings.mapped_network_drives.iter()
                .find(|m| m.remote.eq_ignore_ascii_case(&norm))
            {
                return Ok(m.remote.clone());
            }
        }
        return Err("UNC share is not registered in Settings".into());
    }
    if let Ok(norm) = crate::settings::normalize_cloud_root(&trimmed) {
        if let Some(reg) = settings.cloud_roots.iter().find_map(|r| {
            crate::settings::normalize_cloud_root(r).ok().filter(|x| x.eq_ignore_ascii_case(&norm))
        }) {
            return Ok(reg);
        }
    }
    Err("Invalid drive or unregistered network/cloud source".into())
}

/// Elevation is only meaningful for local NTFS volumes; UNC/cloud sources stay read-only
/// and never request UAC. Pure form for side-effect-free testing.
pub(crate) fn validate_elevated_drive(drive: &str, settings: &crate::settings::AppSettings)
    -> Result<String, String> {
    let d = validate_drive_with(drive, settings)?;
    if d.len() != 2 || !d.as_bytes()[0].is_ascii_alphabetic() || d.as_bytes()[1] != b':' {
        return Err("Elevated restart is only available for local drives".into());
    }
    Ok(d)
}

#[tauri::command]
pub async fn restart_as_admin(drive: String) -> Result<(), String> {
    let verified = validate_elevated_drive(&drive, &crate::settings::load())?;
    tauri::async_runtime::spawn_blocking(move || restart_as_admin_blocking(&verified))
        .await.unwrap_or_else(|e| Err(format!("Elevation task failed: {}", e)))
}

fn elevated_ready_path() -> Option<PathBuf> {
    std::env::var("APPDATA").ok()
        .map(|p| PathBuf::from(p).join("DiskScope").join("elevated-ready"))
}

/// Signal from the elevated process that its Tauri setup completed successfully.
pub(crate) fn write_elevated_ready() {
    if let Some(p) = elevated_ready_path() {
        if let Some(parent) = p.parent() { let _ = fs::create_dir_all(parent); }
        let _ = fs::write(&p, format!("{}", now_ms()));
    }
}

fn restart_as_admin_blocking(drive: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let exe = std::env::current_exe().map_err(|e| format!("Failed to locate exe path: {}", e))?;
        // Quote lpFile: the installation path may contain spaces (e.g. "Disk Management Tool").
        let exe_path = format!("\"{}\"", exe.to_string_lossy());
        let params = format!("--scan {}", drive);
        if let Some(ready) = elevated_ready_path() { let _ = fs::remove_file(&ready); }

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
        debug_log(&format!("restart_as_admin drive={} shell_ret={}", drive, ret.0 as isize));
        if (ret.0 as isize) <= 32 {
            return Err(format!("Elevated launch failed (code {})", ret.0 as isize));
        }
        // Wait for the elevated process to confirm its WebView2/Tauri setup succeeded
        // before terminating this instance; otherwise a failed elevation leaves no window.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while std::time::Instant::now() < deadline {
            if elevated_ready_path().map(|p| p.exists()).unwrap_or(false) {
                debug_log("elevated process ready");
                std::process::exit(0);
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        debug_log("elevated process ready timeout");
        Err("Elevated process did not become ready in time; scanning with standard privileges".into())
    }
    #[cfg(not(windows))]
    {
        let _ = drive;
        Err("Administrator elevation is only supported on Windows".into())
    }
}

#[tauri::command]
pub async fn list_drives() -> Vec<DriveInfo> {
    tauri::async_runtime::spawn_blocking(|| {
        let detected = crate::settings::detect_mapped_drives();
        let mut settings = crate::settings::load();
        if settings.mapped_network_drives != detected {
            settings.mapped_network_drives = detected;
            let _ = crate::settings::save(&settings);
        }
        engine::list_drives_with(&settings)
    }).await.unwrap_or_default()
}

static ACTIVE_SCAN: OnceLock<Mutex<Option<std::sync::Arc<engine::ScanControl>>>> = OnceLock::new();

fn active_scan() -> &'static Mutex<Option<std::sync::Arc<engine::ScanControl>>> {
    ACTIVE_SCAN.get_or_init(|| Mutex::new(None))
}

/// Request cancellation of the running background scan.
#[tauri::command]
pub fn cancel_scan() -> bool {
    if let Ok(g) = active_scan().lock() {
        if let Some(c) = g.as_ref() {
            c.request_cancel();
            return true
        }
    }
    false
}

/// Pause or resume the running background scan.
#[tauri::command]
pub fn pause_scan(paused: bool) -> bool {
    if let Ok(g) = active_scan().lock() {
        if let Some(c) = g.as_ref() {
            c.set_paused(paused);
            return true
        }
    }
    false
}

/// Start a background scan that emits `scan-progress` and `scan-complete` / `scan-cancelled` events.
#[tauri::command]
pub fn scan_drive_async(
    app: tauri::AppHandle, drive: String,
    max_depth: Option<usize>, max_files: Option<usize>, max_children: Option<usize>,
) -> Result<(), String> {
    let drive = validate_drive(&drive)?;
    debug_log(&format!("scan_drive_async start drive={}", drive));
    let control = std::sync::Arc::new(engine::ScanControl::new());
    {
        let mut g = active_scan().lock().map_err(|_| "Scan state unavailable".to_string())?;
        if g.is_some() { return Err("A scan is already in progress".into()) }
        *g = Some(control.clone());
    }
    let app_progress = app.clone();
    let sink: engine::ProgressSink = std::sync::Arc::new(move |p| {
        let _ = app_progress.emit("scan-progress", p);
    });
    let final_sink = sink.clone();
    let app_done = app.clone();
    let done_drive = drive.clone();
    // Emit an immediate "starting" progress event so the UI shows active scanning
    // right away instead of waiting for the 150ms throttle or the first chunk.
    let _ = app.emit("scan-progress", engine::ScanProgress {
        drive: done_drive.clone(), phase: "starting".into(),
        files: 0, bytes: 0, elapsed_ms: 0, paused: false,
    });
    std::thread::spawn(move || {
        // Catch panics so ACTIVE_SCAN is always released and the UI never waits forever.
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            engine::scan_with_progress(
                &done_drive,
                max_depth.unwrap_or(7).clamp(1, 64),
                max_files.unwrap_or(500_000).clamp(1_000, 2_000_000),
                max_children.unwrap_or(150).clamp(20, 1_000),
                Some(sink), Some(control.clone()),
            )
        }));
        if let Ok(mut g) = active_scan().lock() { *g = None }
        match outcome {
            Ok(Some(res)) if !control.canceled() => {
                debug_log(&format!("scan_drive_async complete drive={} files={} engine={}",
                    res.meta.drive, res.meta.file_count, res.meta.engine));
                authorize_drive(&res.meta.drive);
                control.emit(&done_drive, "done", res.meta.file_count, res.meta.total_bytes, Some(final_sink.as_ref()));
                let _ = app_done.emit("scan-complete", res);
            }
            Ok(_) if control.canceled() => {
                debug_log(&format!("scan_drive_async cancelled drive={}", done_drive));
                let _ = app_done.emit("scan-cancelled", serde_json::json!({ "drive": done_drive }));
            }
            Ok(_) => {
                debug_log(&format!("scan_drive_async no result drive={}", done_drive));
                let _ = app_done.emit("scan-failed", serde_json::json!({
                    "drive": done_drive, "message": "Scan returned no results"
                }));
            }
            Err(_) => {
                debug_log(&format!("scan_drive_async panicked drive={}", done_drive));
                let _ = app_done.emit("scan-failed", serde_json::json!({
                    "drive": done_drive, "message": "Scan engine encountered an unexpected error"
                }));
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn scan_drive(drive: String, max_depth: Option<usize>, max_files: Option<usize>, max_children: Option<usize>) -> Result<ScanResult, String> {
    tauri::async_runtime::spawn_blocking(move || scan_drive_blocking(&drive, max_depth, max_files, max_children))
        .await.unwrap_or_else(|e| Err(format!("Scan task failed: {}", e)))
}

fn scan_drive_blocking(drive: &str, max_depth: Option<usize>, max_files: Option<usize>, max_children: Option<usize>) -> Result<ScanResult, String> {
    let drive = validate_drive(drive)?;
    // Bound IPC parameters so a malformed request cannot trigger unbounded work or memory use.
    let res = engine::scan(
        &drive,
        max_depth.unwrap_or(7).clamp(1, 64),
        max_files.unwrap_or(500_000).clamp(1_000, 2_000_000),
        max_children.unwrap_or(150).clamp(20, 1_000),
    );
    if res.meta.drive.len() >= 2 {
        authorize_drive(&res.meta.drive);
    }
    Ok(res)
}

/// Write a snapshot as gzip-compressed JSON; legacy plain `.json` files stay readable.
pub(crate) fn write_snapshot(dir: &std::path::Path, id: &str, snap: &Snapshot) -> Result<(), String> {
    use std::io::Write;
    let s = serde_json::to_string(snap).map_err(|e| format!("Failed to serialize snapshot: {}", e))?;
    let path = dir.join(format!("{}.json.gz", id));
    let file = fs::File::create(path).map_err(|e| format!("Failed to save snapshot: {}", e))?;
    let mut enc = flate2::write::GzEncoder::new(file, flate2::Compression::default());
    enc.write_all(s.as_bytes()).map_err(|e| format!("Failed to compress snapshot: {}", e))?;
    enc.finish().map_err(|e| format!("Failed to finalize snapshot: {}", e))?;
    Ok(())
}

fn read_snapshot_file(path: &std::path::Path) -> Result<Snapshot, String> {
    use std::io::Read;
    let s = if path.file_name().and_then(|n| n.to_str()).map(|n| n.ends_with(".gz")).unwrap_or(false) {
        let file = fs::File::open(path).map_err(|e| format!("Snapshot not found: {}", e))?;
        let mut dec = flate2::read::GzDecoder::new(file);
        let mut s = String::new();
        dec.read_to_string(&mut s).map_err(|e| format!("Failed to decompress snapshot: {}", e))?;
        s
    } else {
        fs::read_to_string(path).map_err(|e| format!("Snapshot not found: {}", e))?
    };
    serde_json::from_str(&s).map_err(|e| format!("Failed to parse snapshot: {}", e))
}

/// Minimal snapshot shape for the sidebar/trend list: deserialize only metadata,
/// skipping the full file tree, which can hold hundreds of thousands of nodes.
#[derive(serde::Deserialize)]
struct SnapshotSummary {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    created_at: u64,
    #[serde(default)]
    drive: Option<String>,
    result: SnapshotMetaOnly,
}

#[derive(serde::Deserialize)]
struct SnapshotMetaOnly {
    meta: ScanMeta,
}

fn empty_scan_result(meta: ScanMeta) -> ScanResult {
    ScanResult {
        meta,
        root: FileNode {
            id: String::new(), name: String::new(), path: String::new(),
            node_type: "dir".into(), size: 0, total: 0, file_count: 0,
            mtime: 0, atime: 0, category: FileCategory::Other,
            children: Some(Vec::new()),
        },
        type_stats: Vec::new(), top_files: Vec::new(), duplicate_groups: Vec::new(),
    }
}

fn read_snapshot_summary(path: &std::path::Path) -> Result<Snapshot, String> {
    let is_gz = path.file_name().and_then(|n| n.to_str())
        .map(|n| n.ends_with(".gz")).unwrap_or(false);
    let file = fs::File::open(path).map_err(|e| format!("Snapshot not found: {}", e))?;
    let summary: SnapshotSummary = if is_gz {
        let mut dec = flate2::read::GzDecoder::new(file);
        serde_json::from_reader(&mut dec).map_err(|e| format!("Failed to parse snapshot: {}", e))?
    } else {
        serde_json::from_reader(file).map_err(|e| format!("Failed to parse snapshot: {}", e))?
    };
    Ok(Snapshot {
        id: summary.id, name: summary.name, created_at: summary.created_at,
        drive: summary.drive, result: empty_scan_result(summary.result.meta),
    })
}

pub(crate) fn list_snapshots_from(dir: &std::path::Path) -> Result<Vec<Snapshot>, String> {
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for e in entries.flatten() {
            let p = e.path();
            let is_snap = p.file_name().and_then(|n| n.to_str())
                .map(|n| n.ends_with(".json.gz") || n.ends_with(".json")).unwrap_or(false);
            if is_snap {
                if let Ok(snap) = read_snapshot_summary(&p) { out.push(snap) }
            }
        }
    }
    out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(out)
}

#[tauri::command]
pub async fn list_snapshots() -> Result<Vec<Snapshot>, String> {
    tauri::async_runtime::spawn_blocking(|| list_snapshots_from(&snapshot_dir()?))
        .await.unwrap_or_else(|e| Err(format!("Snapshot task failed: {}", e)))
}

/// Remove oldest snapshots beyond the configured retention (0 = unlimited).
pub(crate) fn prune_snapshots(retention: usize) {
    if retention == 0 { return }
    let Ok(dir) = snapshot_dir() else { return };
    let Ok(entries) = fs::read_dir(&dir) else { return };
    let mut files: Vec<(u64, PathBuf)> = Vec::new();
    for e in entries.flatten() {
        let p = e.path();
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if name.ends_with(".json.gz") || name.ends_with(".json") {
            let mtime = fs::metadata(&p).and_then(|m| m.modified()).ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64).unwrap_or(0);
            files.push((mtime, p));
        }
    }
    if files.len() <= retention { return }
    files.sort_by(|a, b| b.0.cmp(&a.0)); // newest first
    for (_, p) in files.into_iter().skip(retention) {
        let _ = fs::remove_file(p);
    }
}

#[tauri::command]
pub async fn save_snapshot(name: String, result: ScanResult) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || save_snapshot_blocking(&name, result))
        .await.unwrap_or_else(|e| Err(format!("Snapshot task failed: {}", e)))
}

fn save_snapshot_blocking(name: &str, result: ScanResult) -> Result<String, String> {
    let name: String = name.chars().filter(|c| !c.is_control()).take(200).collect::<String>().trim().to_string();
    if name.is_empty() { return Err("Snapshot name cannot be empty".into()) }
    let id = format!("{}-{}", now_ms(), rand_suffix());
    let snap = Snapshot {
        id: id.clone(), name, created_at: now_ms(),
        drive: Some(result.meta.drive.clone()), result,
    };
    let dir = snapshot_dir()?;
    write_snapshot(&dir, &id, &snap)?;
    prune_snapshots(crate::settings::load().snapshot_retention);
    Ok(id)
}

pub(crate) fn load_snapshot_from(dir: &std::path::Path, clean: &str) -> Result<Snapshot, String> {
    let gz = dir.join(format!("{}.json.gz", clean));
    let plain = dir.join(format!("{}.json", clean));
    let path = if gz.exists() { gz } else { plain };
    read_snapshot_file(&path)
}

#[tauri::command]
pub async fn load_snapshot(id: String) -> Result<Snapshot, String> {
    tauri::async_runtime::spawn_blocking(move || load_snapshot_blocking(&id))
        .await.unwrap_or_else(|e| Err(format!("Snapshot task failed: {}", e)))
}

fn load_snapshot_blocking(id: &str) -> Result<Snapshot, String> {
    let clean: String = id.chars().filter(|c| c.is_alphanumeric() || *c == '-').collect();
    if clean.is_empty() { return Err("Invalid snapshot ID".into()) }
    load_snapshot_from(&snapshot_dir()?, &clean)
}

/// Delete a snapshot (ID whitelist sanitization; only deletes snapshot files in our own directory)
#[tauri::command]
pub async fn delete_snapshot(id: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || delete_snapshot_blocking(&id))
        .await.unwrap_or_else(|e| Err(format!("Snapshot task failed: {}", e)))
}

fn delete_snapshot_blocking(id: &str) -> Result<bool, String> {
    let clean: String = id.chars().filter(|c| c.is_alphanumeric() || *c == '-').collect();
    if clean.is_empty() { return Err("Invalid snapshot ID".into()) }
    let dir = snapshot_dir()?;
    let gz = dir.join(format!("{}.json.gz", clean));
    let plain = dir.join(format!("{}.json", clean));
    let path = if gz.exists() { gz } else if plain.exists() { plain } else { return Ok(false) };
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
    // Windows paths are case-insensitive: key by lower-case path to avoid false added/removed pairs
    // when drive letter or directory casing differs between snapshots.
    fn flatten(n: &FileNode, m: &mut std::collections::HashMap<String, (String, u64)>) {
        m.insert(n.path.to_lowercase(), (n.path.clone(), n.total));
        if let Some(ref kids) = n.children { for c in kids { flatten(c, m) } }
    }
    let mut before_map = std::collections::HashMap::new();
    let mut after_map = std::collections::HashMap::new();
    flatten(&before.root, &mut before_map);
    flatten(&after.root, &mut after_map);

    // Iterate the two maps directly instead of merging/sorting every key upfront:
    // on a 400k-node volume this removes one large Vec allocation and O(n log n) sort.
    let mut out = Vec::new();
    let push = |k: &String, b: u64, a: u64,
                display: &str, out: &mut Vec<DiffEntry>| {
        if k == "__total_usage__" || b == a { return }
        let delta = (a as i128 - b as i128).clamp(i64::MIN as i128, i64::MAX as i128) as i64;
        let kind = if b == 0 { "added" } else if a == 0 { "removed" }
                   else if delta > 0 { "grown" } else { "shrunk" };
        out.push(DiffEntry {
            name: node_display_name(display),
            path: display.to_string(),
            kind: kind.into(), delta, before: b, after: a,
        });
    };
    for (k, (display_before, b)) in &before_map {
        let (a, display) = match after_map.get(k) {
            Some((display_after, a)) => (*a, display_after.as_str()),
            None => (0, display_before.as_str()),
        };
        push(k, *b, a, display, &mut out);
    }
    for (k, (display_after, a)) in &after_map {
        if !before_map.contains_key(k) {
            push(k, 0, *a, display_after, &mut out);
        }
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
pub async fn compare_snapshot(a: String, current: Option<ScanResult>) -> Result<Vec<DiffEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let snap = load_snapshot_blocking(&a)?;
        diff_results(&snap.result, &current.ok_or_else(|| "Missing current scan result".to_string())?)
    }).await.unwrap_or_else(|e| Err(format!("Compare task failed: {}", e)))
}

/// Compare snapshot A vs snapshot B
#[tauri::command]
pub async fn compare_snapshots(a: String, b: String) -> Result<Vec<DiffEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let sa = load_snapshot_blocking(&a)?;
        let sb = load_snapshot_blocking(&b)?;
        diff_results(&sa.result, &sb.result)
    }).await.unwrap_or_else(|e| Err(format!("Compare task failed: {}", e)))
}

/// Real cleanup: move to the Recycle Bin and return per-item results
#[tauri::command]
pub async fn cleanup_files(paths: Vec<String>) -> CleanupResult {
    tauri::async_runtime::spawn_blocking(move || cleanup_files_blocking(paths))
        .await.unwrap_or_else(|_| CleanupResult {
            ok: false, succeeded: 0, failed: 1, freed_bytes: 0,
            items: Vec::new(), to_recycle_bin: false,
        })
}

fn cleanup_files_blocking(paths: Vec<String>) -> CleanupResult {
    if paths.len() > 10_000 {
        return CleanupResult {
            ok: false, succeeded: 0, failed: 1, freed_bytes: 0,
            items: vec![CleanupItemResult {
                path: String::new(), ok: false, message: "Too many cleanup paths (limit 10000)".into(),
            }],
            to_recycle_bin: false,
        };
    }
    crate::cleanup::cleanup(paths)
}

/// Persistent cleanup / undo audit log (oldest first).
#[tauri::command]
pub async fn get_cleanup_log() -> Vec<crate::audit::CleanupLogEntry> {
    tauri::async_runtime::spawn_blocking(|| crate::audit::read_all()).await.unwrap_or_default()
}

/// Number of cleanup batches available for session-level undo.
#[tauri::command]
pub fn can_undo_cleanup() -> usize {
    crate::audit::undo_count()
}

/// Undo the last cleanup batch via Recycle Bin FO_UNDO and record the action in the audit log.
#[tauri::command]
pub async fn undo_cleanup() -> Result<crate::audit::CleanupLogEntry, String> {
    tauri::async_runtime::spawn_blocking(|| undo_cleanup_blocking())
        .await.unwrap_or_else(|e| Err(format!("Undo task failed: {}", e)))
}

fn undo_cleanup_blocking() -> Result<crate::audit::CleanupLogEntry, String> {
    let paths = crate::audit::pop_undo()
        .ok_or_else(|| "No cleanup batch to undo in this session".to_string())?;
    let outcome = crate::audit::undo_paths(&paths);
    let (restored, warning) = match outcome {
        Ok(n) => (n, None),
        Err(e) => (0, Some(format!("{}; items remain in the Recycle Bin for manual restore", e))),
    };
    let items: Vec<CleanupItemResult> = paths.into_iter().enumerate().map(|(i, path)| CleanupItemResult {
        ok: warning.is_none() && i < restored,
        message: warning.clone().unwrap_or_else(|| {
            if i < restored { "Restored from Recycle Bin".into() }
            else { "No matching Recycle Bin item found".into() }
        }),
        path,
    }).collect();
    let succeeded = items.iter().filter(|i| i.ok).count();
    crate::audit::append("undo", succeeded, items.len() - succeeded, 0, true, items)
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

/// Reveal an existing local file in Windows Explorer (read-only selection, no launch).
#[tauri::command]
pub fn reveal_in_explorer(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::process::Command;
        let p = std::path::Path::new(&path);
        if path.starts_with(r"\\") || !p.is_absolute() || !p.exists() {
            return Err("Only existing local paths can be revealed in Explorer".into());
        }
        // Directories open their contents; files are selected in their parent folder.
        let arg = if p.is_dir() {
            format!("\"{}\"", path)
        } else {
            format!("/select,\"{}\"", path)
        };
        Command::new("explorer.exe")
            .arg(arg)
            .spawn()
            .map_err(|e| format!("Unable to launch Explorer: {}", e))?;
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

/// Batch risk grading: one IPC round-trip and shared prefix cache for large cleanup lists.
#[tauri::command]
pub async fn check_risk_batch(paths: Vec<String>) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut cache = crate::cleanup::RiskCache::new();
        paths.iter().take(10_000).map(|p| match crate::cleanup::is_safe_to_delete_cached(p, &mut cache) {
            Ok(_) => "safe".to_string(),
            Err(_) => "protected".to_string(),
        }).collect()
    }).await.unwrap_or_default()
}

/// Exact content-hash dedupe (SHA-256, streaming file reads)
#[tauri::command]
pub async fn hash_duplicates(candidates: Vec<DuplicateGroup>) -> crate::hash::HashResult {
    tauri::async_runtime::spawn_blocking(move || {
        // Only hash files under drives that were actually scanned and pass the safety boundary.
        let mut risk_cache = crate::cleanup::RiskCache::new();
        let filtered: Vec<DuplicateGroup> = candidates.into_iter().take(5_000).filter_map(|mut g| {
            g.files.retain(|p| is_authorized_file_cached(p, &mut risk_cache));
            if g.files.len() >= 2 { Some(g) } else { None }
        }).collect();
        crate::hash::hash_duplicates(filtered)
    }).await.unwrap_or_else(|_| crate::hash::HashResult { groups: Vec::new(), hashed: 0, failed: 0 })
}

fn rand_suffix() -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().subsec_nanos();
    format!("{:08x}-{:x}", nanos, std::process::id())
}

fn schedule_file() -> PathBuf {
    std::env::var("APPDATA")
        .map(|p| PathBuf::from(p).join("DiskScope").join("schedule.json"))
        .unwrap_or_else(|_| std::env::temp_dir().join("diskscope-schedule.json"))
}

fn load_schedule_config() -> Option<ScheduleConfig> {
    let s = fs::read_to_string(schedule_file()).ok()?;
    serde_json::from_str(&s).ok()
}

fn save_schedule_config(cfg: &ScheduleConfig) -> Result<(), String> {
    let path = schedule_file();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Cannot create config directory: {}", e))?;
    }
    let s = serde_json::to_string(cfg).map_err(|e| format!("Cannot serialize schedule config: {}", e))?;
    fs::write(path, s).map_err(|e| format!("Cannot save schedule config: {}", e))
}

pub(crate) fn validate_interval(interval: &str) -> bool {
    if matches!(interval, "daily" | "weekly" | "monthly") { return true }
    if let Some(rest) = interval.strip_prefix("hours:") {
        return rest.parse::<u64>().map(|n| (1..=720).contains(&n)).unwrap_or(false);
    }
    false
}

/// Restore the persisted schedule on application startup.
pub(crate) fn restore_schedule(app: tauri::AppHandle) {
    if let Some(cfg) = load_schedule_config() {
        if cfg.enabled && validate_drive(&cfg.drive).is_ok() && validate_interval(&cfg.interval) {
            crate::schedule::start(app, cfg);
        }
    }
}

/// Configure scheduled scans (enable / disable), persisting the config for the next launch.
/// Returns the resulting running state, or an explicit error so the UI never mistakes a
/// busy worker / invalid drive for "schedule disabled".
#[tauri::command]
pub fn configure_schedule(app: tauri::AppHandle, config: ScheduleConfig) -> Result<bool, String> {
    if config.enabled {
        if validate_drive(&config.drive).is_err() {
            crate::schedule::stop();
            return Err("Invalid drive letter (expected e.g. C:)".into());
        }
        if !validate_interval(&config.interval) {
            crate::schedule::stop();
            return Err("Invalid schedule interval".into());
        }
        if let Err(e) = save_schedule_config(&config) {
            eprintln!("Schedule configuration not persisted: {}", e);
        }
        if !crate::schedule::start(app, config) {
            return Err("Previous scheduled scan is still running; please retry shortly".into());
        }
    } else {
        crate::schedule::stop();
        if let Err(e) = save_schedule_config(&config) {
            eprintln!("Schedule configuration not persisted: {}", e);
        }
    }
    Ok(crate::schedule::is_running())
}

/// Persisted schedule configuration (source of truth for the UI).
#[tauri::command]
pub fn get_schedule_config() -> Option<ScheduleConfig> {
    load_schedule_config()
}

/// Query whether the scheduler is running
#[tauri::command]
pub fn schedule_status() -> bool {
    crate::schedule::is_running()
}

/// Persisted user settings (exclusion rules, snapshot retention, audit log switch).
#[tauri::command]
pub fn get_settings() -> crate::settings::AppSettings {
    crate::settings::load()
}

/// Enumerate installed Windows applications from the Uninstall registry views.
#[tauri::command]
pub async fn list_installed_apps() -> Vec<crate::apps::InstalledApp> {
    tauri::async_runtime::spawn_blocking(crate::apps::list_installed_apps)
        .await.unwrap_or_default()
}

/// Open Windows' built-in Apps & features page for user-confirmed uninstallation.
#[tauri::command]
pub async fn open_uninstall_settings() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(crate::apps::open_uninstall_settings)
        .await.unwrap_or_else(|e| Err(format!("Task failed: {}", e)))
}

#[tauri::command]
pub async fn save_settings(settings: crate::settings::AppSettings) -> Result<crate::settings::AppSettings, String> {
    tauri::async_runtime::spawn_blocking(move || save_settings_blocking(settings))
        .await.unwrap_or_else(|e| Err(format!("Settings task failed: {}", e)))
}

fn save_settings_blocking(mut settings: crate::settings::AppSettings) -> Result<crate::settings::AppSettings, String> {
    // Keep only well-formed, deduplicated UNC/cloud roots (case-insensitive).
    let mut seen = std::collections::HashSet::new();
    settings.unc_roots = settings.unc_roots.iter()
        .filter_map(|s| crate::settings::normalize_unc_root(s).ok())
        .filter(|s| seen.insert(s.to_ascii_lowercase()))
        .collect();
    settings.cloud_roots = settings.cloud_roots.iter()
        .filter_map(|s| crate::settings::normalize_cloud_root(s).ok())
        .filter(|s| seen.insert(s.to_ascii_lowercase()))
        .collect();
    settings.double_click_action = crate::settings::normalize_double_click_action(&settings.double_click_action);
    // Keep mapped drive metadata in sync with HKCU\Network, including when all mappings are removed.
    settings.mapped_network_drives = crate::settings::detect_mapped_drives();
    crate::settings::save(&settings)?;
    prune_snapshots(settings.snapshot_retention);
    Ok(settings)
}
