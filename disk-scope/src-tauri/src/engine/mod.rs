// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

pub mod mft;
pub mod walker;

use crate::models::*;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgress {
    pub drive: String,
    pub phase: String,
    pub files: u64,
    pub bytes: u64,
    pub elapsed_ms: u64,
    #[serde(default)]
    pub paused: bool,
}

/// Progress/pause/cancellation state shared by a single foreground or background scan.
pub struct ScanControl {
    pub cancel: AtomicBool,
    pub paused: AtomicBool,
    pause_started_ms: AtomicU64,
    paused_total_ms: AtomicU64,
    pause_lock: Mutex<()>,
    pause_cvar: Condvar,
    started: std::time::Instant,
    last_emit_ms: std::sync::atomic::AtomicU64,
}

impl ScanControl {
    pub fn new() -> Self {
        Self {
            cancel: AtomicBool::new(false),
            paused: AtomicBool::new(false),
            pause_started_ms: AtomicU64::new(0),
            paused_total_ms: AtomicU64::new(0),
            pause_lock: Mutex::new(()),
            pause_cvar: Condvar::new(),
            started: std::time::Instant::now(),
            last_emit_ms: std::sync::atomic::AtomicU64::new(0),
        }
    }
    fn raw_elapsed_ms(&self) -> u64 { self.started.elapsed().as_millis() as u64 }
    /// Close out the current pause interval; caller must hold `pause_lock`.
    fn finish_pause(&self) {
        if self.paused.swap(false, Ordering::Relaxed) {
            let start = self.pause_started_ms.load(Ordering::Relaxed);
            let delta = self.raw_elapsed_ms().saturating_sub(start);
            self.paused_total_ms.fetch_add(delta, Ordering::Relaxed);
        }
    }
    pub fn canceled(&self) -> bool { self.cancel.load(Ordering::Relaxed) }
    pub fn request_cancel(&self) {
        {
            let _guard = self.pause_lock.lock().unwrap_or_else(|e| e.into_inner());
            self.finish_pause();
            self.cancel.store(true, Ordering::Relaxed);
        }
        self.pause_cvar.notify_all();
    }
    pub fn is_paused(&self) -> bool { self.paused.load(Ordering::Relaxed) }
    pub fn set_paused(&self, paused: bool) {
        {
            let _guard = self.pause_lock.lock().unwrap_or_else(|e| e.into_inner());
            if paused {
                if !self.paused.swap(true, Ordering::Relaxed) {
                    self.pause_started_ms.store(self.raw_elapsed_ms(), Ordering::Relaxed);
                }
            } else {
                self.finish_pause();
            }
        }
        self.pause_cvar.notify_all();
    }
    /// Park the scan thread while paused; return immediately if cancellation is requested.
    pub fn wait_if_paused(&self) {
        loop {
            let guard = self.pause_lock.lock().unwrap_or_else(|e| e.into_inner());
            if !self.is_paused() || self.canceled() { return }
            let _ = self.pause_cvar.wait_timeout(guard, Duration::from_millis(100));
        }
    }
    /// Active scan time in milliseconds, excluding any time spent paused.
    /// Holds `pause_lock` so a concurrent pause/resume settlement cannot produce
    /// a transient reading that includes the paused interval.
    pub fn elapsed_ms(&self) -> u64 {
        let _guard = self.pause_lock.lock().unwrap_or_else(|e| e.into_inner());
        let total = self.paused_total_ms.load(Ordering::Relaxed);
        if self.is_paused() {
            self.pause_started_ms.load(Ordering::Relaxed).saturating_sub(total)
        } else {
            self.raw_elapsed_ms().saturating_sub(total)
        }
    }
    /// Throttle progress events to once every 150 ms.
    pub fn emit(&self, drive: &str, phase: &str, files: u64, bytes: u64,
                sink: Option<&(dyn Fn(ScanProgress) + Send + Sync)>) {
        let now = self.elapsed_ms();
        let prev = self.last_emit_ms.load(Ordering::Relaxed);
        if now >= prev + 150 && self.last_emit_ms.compare_exchange(prev, now, Ordering::Relaxed, Ordering::Relaxed).is_ok() {
            if let Some(f) = sink {
                f(ScanProgress { drive: drive.into(), phase: phase.into(), files, bytes, elapsed_ms: now, paused: self.is_paused() });
            }
        }
    }
}

/// Lower the calling scan thread's CPU priority so interactive UI stays responsive.
/// Best-effort: failures are ignored (e.g. restricted environments).
pub(crate) fn lower_scan_priority() {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL};
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

pub(crate) fn drive_root(drive: &str) -> String {
    let d = drive.trim().replace('/', "\\");
    if d.starts_with(r"\\") { return d.trim_end_matches('\\').to_string() }
    let d = d.trim_end_matches('\\');
    let b = d.as_bytes();
    if b.len() == 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
        format!("{}\\", d)
    } else if b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\' {
        d.to_string() // cloud-sync folder on a local drive
    } else {
        format!("{}:", d)
    }
}

fn is_local_volume_root(drive: &str) -> bool {
    let b = drive.as_bytes();
    if !(b.len() == 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\') {
        return false
    }
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::GetDriveTypeW;
        // DRIVE_FIXED = 3. MFT direct read only works on local NTFS volumes; mapped
        // network drives (DRIVE_REMOTE = 4) must go straight to recursive traversal
        // instead of attempting to open \\.\X: and stalling or failing.
        let w: Vec<u16> = drive.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe { GetDriveTypeW(PCWSTR(w.as_ptr())) == 3 }
    }
    #[cfg(not(windows))]
    false
}

/// Aggregate pruned children into a single non-deletable virtual node.
/// Uses a single separator so a drive root yields `C:\__others__` (never `C:::__others__`).
pub(crate) fn make_virtual_node(path: &str, rest: Vec<FileNode>) -> FileNode {
    let base = path.trim_end_matches('\\');
    let rest_total: u64 = rest.iter().fold(0u64, |s, c| s.saturating_add(c.total));
    let rest_files: u64 = rest.iter().fold(0u64, |s, c| s.saturating_add(c.file_count));
    let n = rest.len();
    let id = format!("{}\\__others__", base);
    FileNode {
        id: id.clone(), name: format!("Other {} items", n), path: id,
        node_type: "virtual".into(), size: 0, total: rest_total,
        file_count: rest_files, mtime: 0, atime: 0, category: FileCategory::Other,
        children: Some(Vec::new()),
    }
}

/// Aggregate files smaller than `min_bytes` inside each directory into one virtual node.
/// Directory totals and volume-wide statistics are unchanged; virtual nodes are excluded from
/// cleanup and search. Called with the user-configured threshold (0 = disabled).
pub(crate) fn aggregate_small_files(node: &mut FileNode, min_bytes: u64) {
    if min_bytes == 0 { return }
    if let Some(ref mut kids) = node.children {
        let mut small: Vec<FileNode> = Vec::new();
        let mut kept: Vec<FileNode> = Vec::new();
        for c in kids.drain(..) {
            if c.node_type == "file" && c.total < min_bytes { small.push(c) }
            else { kept.push(c) }
        }
        if small.len() >= 2 {
            let bytes: u64 = small.iter().fold(0, |s, c| s.saturating_add(c.total));
            let files: u64 = small.iter().fold(0, |s, c| s.saturating_add(c.file_count));
            let n = small.len();
            let id = format!("{}\\__small__::__others__", node.path.trim_end_matches('\\'));
            kept.push(FileNode {
                id: id.clone(), name: format!("Small files ({})", n), path: id,
                node_type: "virtual".into(), size: 0, total: bytes, file_count: files,
                mtime: 0, atime: 0, category: FileCategory::Other, children: Some(Vec::new()),
            });
        } else {
            kept.extend(small);
        }
        *kids = kept;
        for c in kids.iter_mut() { aggregate_small_files(c, min_bytes) }
    }
}

/// Main scan entry: try MFT direct read first, fall back to recursive traversal on failure.
pub fn scan(drive: &str, max_depth: usize, max_files: usize, max_children: usize) -> ScanResult {
    scan_with_progress(drive, max_depth, max_files, max_children, None, None)
        .unwrap_or_else(|| empty_result(&drive_root(drive)))
}

fn empty_result(drive: &str) -> ScanResult {
    ScanResult {
        meta: ScanMeta {
            drive: drive.into(), scanned_at: now_ms(), duration_ms: 0,
            file_count: 0, dir_count: 0, total_bytes: 0, truncated: false,
            skipped: Vec::new(), engine: "Cancelled".into(),
        },
        root: FileNode {
            id: drive.into(), name: drive.into(), path: drive.into(),
            node_type: "dir".into(), size: 0, total: 0, file_count: 0, mtime: 0, atime: 0,
            category: FileCategory::Other, children: Some(Vec::new()),
        },
        type_stats: Vec::new(), top_files: Vec::new(), duplicate_groups: Vec::new(),
    }
}

/// Scan with optional throttled progress reporting and cancellation. Returns None when cancelled.
pub type ProgressSink = Arc<dyn Fn(ScanProgress) + Send + Sync>;

pub fn scan_with_progress(
    drive: &str, max_depth: usize, max_files: usize, max_children: usize,
    sink: Option<ProgressSink>, control: Option<Arc<ScanControl>>,
) -> Option<ScanResult> {
    let drive = drive_root(drive);
    lower_scan_priority();
    if let Some(c) = &control { c.wait_if_paused() }
    if control.as_ref().map(|c| c.canceled()).unwrap_or(false) { return None }
    let emit = |phase: &str, files: u64, bytes: u64| {
        if let Some(c) = &control { c.emit(&drive, phase, files, bytes, sink.as_deref()) }
    };
    // MFT direct read only applies to local NTFS volumes; UNC shares and cloud folders use traversal.
    let mft_result = if is_local_volume_root(&drive) {
        mft::scan_mft_control(&drive, max_files, max_depth, max_children, control.clone(), &emit)
    } else {
        Err("MFT direct read requires a local volume".into())
    };

    let mut result = match mft_result {
        Ok(out) => {
            if let Some(c) = &control { c.wait_if_paused() }
            if control.as_ref().map(|c| c.canceled()).unwrap_or(false) { return None }
            // MFT succeeded: recompute category stats from the tree
            fn collect(n: &FileNode, m: &mut std::collections::HashMap<FileCategory, (u64, u64)>) {
                if n.node_type == "file" {
                    let e = m.entry(n.category).or_insert((0, 0));
                    e.0 += n.size; e.1 += 1;
                }
                if let Some(ref kids) = n.children { for c in kids { collect(c, m) } }
            }
            let mut map = std::collections::HashMap::new();
            collect(&out.root, &mut map);
            let mut type_stats: Vec<TypeStat> = map.into_iter()
                .map(|(category, (bytes, count))| TypeStat { category, bytes, count })
                .collect();
            type_stats.sort_by(|a, b| b.bytes.cmp(&a.bytes));
            emit("building-tree", out.file_count, out.root.total);

            ScanResult {
                meta: ScanMeta {
                    drive: drive.clone(), scanned_at: now_ms(), duration_ms: out.duration_ms,
                    file_count: out.file_count, dir_count: out.dir_count,
                    total_bytes: out.root.total, truncated: out.truncated,
                    skipped: Vec::new(), engine: out.engine_label,
                },
                root: out.root, type_stats, top_files: out.top_files,
                duplicate_groups: out.duplicate_groups,
            }
        }
        Err(_mft_err) => {
            if control.as_ref().map(|c| c.canceled()).unwrap_or(false) { return None }
            // Fallback: recursive traversal
            let (root, top_files, duplicate_groups, ctx, duration) =
                walker::scan_walk_control(&drive, max_depth, max_files, max_children, control, sink)?;
            let type_stats = walker::take_type_stats(&ctx);
            ScanResult {
                meta: ScanMeta {
                    drive: drive.clone(), scanned_at: now_ms(), duration_ms: duration,
                    file_count: ctx.file_count, dir_count: ctx.dir_count,
                    total_bytes: ctx.total_bytes, truncated: ctx.truncated,
                    skipped: ctx.skipped.clone(),
                    engine: if is_local_volume_root(&drive) {
                        "Recursive traversal (fallback)".into()
                    } else {
                        "Recursive traversal (network/cloud · read-only)".into()
                    },
                },
                root, type_stats, top_files, duplicate_groups,
            }
        }
    };
    aggregate_small_files(&mut result.root, crate::settings::load().min_node_size);
    Some(result)
}

pub fn list_drives() -> Vec<DriveInfo> {
    list_drives_with(&crate::settings::load())
}

/// Convert the `GetLogicalDrives` bitmask into drive letters without touching any volume.
pub(crate) fn logical_drive_letters_from_mask(mask: u32) -> Vec<char> {
    (0..26).filter(|i| (mask & (1u32 << i)) != 0).map(|i| (b'A' + i as u8) as char).collect()
}

/// Probe one root for capacity and drive type. Runs on a dedicated thread with a bounded
/// wait so an offline SMB / virtual drive cannot stall enumeration or freeze the UI.
/// Returns (total_bytes, free_bytes, GetDriveTypeW result).
fn probe_root(root: &str) -> Option<(u64, u64, u32)> {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW};
        let w: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
        let dtype = unsafe { GetDriveTypeW(PCWSTR(w.as_ptr())) };
        let mut free_bytes = 0u64;
        let mut total_bytes = 0u64;
        let mut total_free = 0u64;
        let _ = unsafe {
            GetDiskFreeSpaceExW(PCWSTR(w.as_ptr()), Some(&mut free_bytes), Some(&mut total_bytes), Some(&mut total_free))
        };
        Some((total_bytes, free_bytes, dtype))
    }
    #[cfg(not(windows))]
    {
        if std::path::Path::new(root).exists() { Some((0, 0, 0)) } else { None }
    }
}

/// Enumerate local drives plus registered UNC/cloud sources using explicit settings.
/// Disk I/O is parallelized behind a short deadline: letters are always listed, even when
/// a slow network drive does not answer in time (capacity then displays as `—`).
pub(crate) fn list_drives_with(settings: &crate::settings::AppSettings) -> Vec<DriveInfo> {
    let mut roots: Vec<(String, String, String, String)> = Vec::new(); // (name, probe path, label, default kind)
    #[cfg(windows)]
    let mask = unsafe { windows::Win32::Storage::FileSystem::GetLogicalDrives() };
    #[cfg(not(windows))]
    let mask = {
        let mut m = 0u32;
        for c in b'A'..=b'Z' {
            if std::path::Path::new(&format!("{}:\\", c as char)).exists() {
                m |= 1u32 << (c - b'A');
            }
        }
        m
    };
    for c in logical_drive_letters_from_mask(mask) {
        let name = format!("{}:", c);
        roots.push((name.clone(), format!("{}:\\", c), format!("Drive {}", c), "local".into()));
    }
    for root in &settings.unc_roots {
        if let Ok(norm) = crate::settings::normalize_unc_root(root) {
            roots.push((norm.clone(), norm, "Network Share".into(), "unc".into()));
        }
    }
    for root in &settings.cloud_roots {
        if let Ok(norm) = crate::settings::normalize_cloud_root(root) {
            roots.push((norm.clone(), norm.clone(), crate::settings::cloud_provider(&norm).into(), "cloud".into()));
        }
    }

    let mut probes = Vec::with_capacity(roots.len());
    for item in roots {
        let (tx, rx) = std::sync::mpsc::channel();
        let path = item.1.clone();
        std::thread::spawn(move || { let _ = tx.send(probe_root(&path)); });
        probes.push((item, rx));
    }
    let deadline = std::time::Instant::now() + Duration::from_millis(700);
    let mut out = Vec::with_capacity(probes.len());
    for ((name, _, label, default_kind), rx) in probes {
        let wait = deadline.saturating_duration_since(std::time::Instant::now());
        let info = rx.recv_timeout(wait).ok().flatten();
        let (total, free) = info.map(|(t, f, _)| (t, f)).unwrap_or((0, 0));
        // DRIVE_REMOTE = 4: mapped network drives are read-only like registered UNC shares
        // and never trigger UAC elevation.
        let kind = if default_kind == "local" && info.map(|(_, _, dt)| dt) == Some(4) {
            "unc"
        } else {
            default_kind.as_str()
        };
        out.push(DriveInfo { name, label, total, free, kind: kind.into() });
    }
    // Elevated processes cannot see standard-user mapped drive letters, but HKCU\Network
    // keeps the mappings. Expose their UNC targets as read-only NET sources so they remain
    // visible and scannable after UAC elevation.
    let listed: std::collections::HashSet<String> = out.iter().map(|d| d.name.to_ascii_lowercase()).collect();
    for m in &settings.mapped_network_drives {
        if !m.remote.starts_with(r"\\") { continue }
        if listed.contains(&m.letter.to_ascii_lowercase())
            || listed.contains(&m.remote.to_ascii_lowercase()) { continue }
        out.push(DriveInfo {
            name: m.remote.clone(),
            label: format!("{} · Network Share", m.letter),
            total: 0, free: 0, kind: "unc".into(),
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_logical_drive_mask_decoding() {
        assert_eq!(logical_drive_letters_from_mask(0), Vec::<char>::new());
        // Bits 0 (A:), 2 (C:), 25 (Z:)
        assert_eq!(logical_drive_letters_from_mask(1 | 4 | (1 << 25)), vec!['A', 'C', 'Z']);
    }

    #[test]
    fn test_pause_resume_and_cancel_wakeup() {
        let control = Arc::new(ScanControl::new());
        control.set_paused(true);
        assert!(control.is_paused());
        let c2 = control.clone();
        let handle = std::thread::spawn(move || c2.wait_if_paused());
        std::thread::sleep(Duration::from_millis(20));
        control.set_paused(false);
        handle.join().unwrap();

        control.set_paused(true);
        control.request_cancel();
        assert!(control.canceled());
        control.wait_if_paused();
    }

    #[test]
    fn test_pause_duration_excluded_from_elapsed() {
        let control = ScanControl::new();
        std::thread::sleep(Duration::from_millis(30));
        control.set_paused(true);
        let frozen = control.elapsed_ms();
        std::thread::sleep(Duration::from_millis(80));
        assert!(control.elapsed_ms() - frozen < 10, "elapsed must not advance while paused");
        control.set_paused(false);
        assert!(control.elapsed_ms() - frozen < 20, "paused duration must be excluded");
        std::thread::sleep(Duration::from_millis(40));
        assert!(control.elapsed_ms() >= frozen + 25, "elapsed must resume advancing");
    }
}
