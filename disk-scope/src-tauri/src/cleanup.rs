// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

//! File cleanup: move to Recycle Bin (recoverable)
//! Safety measures: canonical path validation, system directory protection on every drive,
//! root system file protection, per-item result logging, and Recycle Bin capability detection.
use crate::models::{CleanupItemResult, CleanupResult};
use std::collections::{HashMap, HashSet};
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use windows::core::PCWSTR;
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::Storage::FileSystem::{
    CreateFileW, GetDriveTypeW, GetFinalPathNameByHandleW, GetFullPathNameW, GetVolumePathNameW,
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, GETFINALPATHNAMEBYHANDLE_FLAGS,
    OPEN_EXISTING,
};
use windows::Win32::UI::Shell::{
    SHFileOperationW, SHFILEOPSTRUCTW, FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION,
    FOF_NOERRORUI, FOF_SILENT,
};

const DRIVE_FIXED: u32 = 3;

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Resolve `.` / `..` and return a canonical absolute Windows path.
/// Rejects UNC, device, and extended-length paths: the application only operates on local drive letters.
pub(crate) fn normalize_path(path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() < 3
        || !bytes[0].is_ascii_alphabetic()
        || bytes[1] != b':'
        || (bytes[2] != b'\\' && bytes[2] != b'/')
    {
        return Err("Rejected: not a local absolute drive path".into());
    }
    let wpath = wide(trimmed);
    let mut buf = vec![0u16; 32768];
    let len = unsafe { GetFullPathNameW(PCWSTR(wpath.as_ptr()), Some(&mut buf), None) };
    if len == 0 || len as usize >= buf.len() {
        return Err("Rejected: cannot normalize path".into());
    }
    let normalized = String::from_utf16_lossy(&buf[..len as usize]);
    Ok(PathBuf::from(normalized))
}

/// Check protected system directories/files on a normalized lower-case Windows path.
/// Whole-subtree protection applies to OS/system directories; user-profile roots are
/// protected only at the directory level so legitimate files under C:\Users\<name>\...
/// (Temp, Downloads, AppData caches) can be cleaned.
fn check_protected(lower: &str) -> Result<(), String> {
    let without_root = lower.trim_end_matches('\\');

    // Drive root (e.g. C:\) is protected
    if without_root.len() == 2 && without_root.ends_with(':') {
        return Err("Rejected: drive root cannot be deleted".into());
    }
    if !lower.starts_with(|c: char| c.is_ascii_lowercase())
        || lower.as_bytes().get(1) != Some(&b':')
        || lower.as_bytes().get(2) != Some(&b'\\')
    {
        return Err("Rejected: not a normalized local drive path".into());
    }

    let p = crate::policy::policy();
    let rest = &lower[3..];
    let parts: Vec<&str> = rest.split('\\').filter(|s| !s.is_empty()).collect();
    if let Some(first) = parts.first() {
        if p.protected_trees.iter().any(|d| d == first) {
            return Err(format!("Rejected: protected system directory {}", first));
        }
        if p.protected_self_dirs.iter().any(|d| d == first) {
            // Protect the container itself and each immediate profile root (e.g. C:\Users\Alice),
            // but allow cleaning files and subdirectories inside a profile.
            if parts.len() <= 2 {
                return Err(format!("Rejected: protected directory {}", parts.join("\\")));
            }
        }
    }
    if let Some(last) = parts.last() {
        if p.protected_file_names.iter().any(|f| f == last) {
            return Err(format!("Rejected: protected system file {}", last));
        }
    }
    Ok(())
}

/// Per-batch cache for reparse-point prefix lookups. Large cleanup lists share the same
/// parent directories, so caching avoids thousands of redundant lstat syscalls.
pub(crate) type RiskCache = HashMap<String, bool>;

/// Reject any reparse point (junction / symlink / mount point) along the path,
/// including intermediate directories. GetFullPathNameW only resolves `..` lexically;
/// SHFileOperationW follows junctions, so a link in an unprotected directory could
/// otherwise reach a protected system folder.
fn has_reparse_component_cached(path: &Path, cache: &mut RiskCache) -> bool {
    let s = path.to_string_lossy().replace('/', "\\");
    let trimmed = s.trim_end_matches('\\');
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() < 3 { return false }
    let mut i = 3usize; // after "C:\"
    loop {
        let prefix: String = chars[..i].iter().collect();
        let is_link = *cache.entry(prefix.clone()).or_insert_with(|| {
            std::fs::symlink_metadata(Path::new(&prefix))
                .map(|meta| (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0) != 0)
                .unwrap_or(false)
        });
        if is_link { return true }
        if i >= chars.len() { break }
        match chars[i..].iter().position(|&c| c == '\\') {
            Some(off) => i += off + 1,
            None => i = chars.len(),
        }
    }
    false
}

/// Resolve the final on-disk path (expands 8.3 short names and reparse points).
/// Returns None when the handle cannot be opened; the reparse-component check still applies.
fn resolved_final_path(path: &Path) -> Option<String> {
    let wpath = wide(&path.to_string_lossy());
    let handle = unsafe {
        CreateFileW(
            PCWSTR(wpath.as_ptr()),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            None,
        )
    }.ok()?;
    // Most paths fit in 4 KiB; grow only when Windows reports a longer final path
    // instead of allocating a 64 KiB buffer for every safety check.
    let mut buf = vec![0u16; 4096];
    let mut len = unsafe { GetFinalPathNameByHandleW(handle, &mut buf, GETFINALPATHNAMEBYHANDLE_FLAGS(0)) };
    if len as usize >= buf.len() {
        buf.resize(len as usize + 1, 0);
        len = unsafe { GetFinalPathNameByHandleW(handle, &mut buf, GETFINALPATHNAMEBYHANDLE_FLAGS(0)) };
    }
    unsafe { let _ = CloseHandle(handle); }
    if len == 0 || len as usize >= buf.len() { return None }
    let s = String::from_utf16_lossy(&buf[..len as usize]);
    Some(s.strip_prefix(r"\\?\").unwrap_or(&s).to_string())
}

/// Safety check with a caller-supplied prefix cache (shared across a batch of paths).
pub(crate) fn is_safe_to_delete_cached(path: &str, cache: &mut RiskCache) -> Result<PathBuf, String> {
    let safe_path = normalize_path(path)?;
    let lower = safe_path.to_string_lossy().to_lowercase().replace('/', "\\");
    check_protected(&lower)?;
    if crate::policy::is_cloud_protected(&lower) {
        return Err("Rejected: cloud storage path is read-only".into());
    }

    if has_reparse_component_cached(&safe_path, cache) {
        return Err("Rejected: path contains a junction or symbolic link".into());
    }
    if let Some(final_path) = resolved_final_path(&safe_path) {
        let final_lower = final_path.to_lowercase().replace('/', "\\");
        check_protected(&final_lower)?;
        if crate::policy::is_cloud_protected(&final_lower) {
            return Err("Rejected: resolved path is inside cloud storage".into());
        }
        if has_reparse_component_cached(Path::new(&final_path), cache) {
            return Err("Rejected: resolved path contains a junction or symbolic link".into());
        }
    }
    Ok(safe_path)
}

/// Safety check: reject system-critical paths, drive roots, reparse points,
/// short-name aliases, and non-normalized paths.
pub(crate) fn is_safe_to_delete(path: &str) -> Result<PathBuf, String> {
    is_safe_to_delete_cached(path, &mut RiskCache::new())
}

/// Whether the volume containing `path` supports Recycle Bin (fixed local disks only).
fn recycle_supported(path: &Path) -> bool {
    let wpath = wide(&path.to_string_lossy());
    let mut root = vec![0u16; 32768];
    let ok = unsafe { GetVolumePathNameW(PCWSTR(wpath.as_ptr()), &mut root) };
    if ok.is_err() { return false }
    let root_str: Vec<u16> = root.iter().copied().take_while(|&c| c != 0).collect();
    if root_str.is_empty() { return false }
    unsafe { GetDriveTypeW(PCWSTR(root_str.as_ptr())) == DRIVE_FIXED }
}

/// Move a single path to the Recycle Bin (FOF_ALLOWUNDO makes it recoverable when supported)
fn move_to_recycle_bin(path: &PathBuf) -> Result<(), String> {
    let meta = std::fs::symlink_metadata(path).map_err(|e| format!("File does not exist: {}", e))?;
    if meta.file_type().is_symlink() || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0) != 0 {
        return Err("Rejected: symbolic links and junctions are not deleted".into());
    }
    // SHFileOperationW requires a double-null-terminated path list
    let mut p = path.to_string_lossy().encode_utf16().collect::<Vec<u16>>();
    p.push(0);
    p.push(0);

    let mut op = SHFILEOPSTRUCTW {
        hwnd: Default::default(),
        wFunc: FO_DELETE,
        pFrom: PCWSTR(p.as_ptr()),
        pTo: PCWSTR::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI).0 as u16,
        fAnyOperationsAborted: Default::default(),
        hNameMappings: Default::default(),
        lpszProgressTitle: PCWSTR::null(),
    };
    let result = unsafe { SHFileOperationW(&mut op) };
    if result == 0 {
        if op.fAnyOperationsAborted.as_bool() {
            return Err("Operation was aborted".into());
        }
        Ok(())
    } else {
        Err(format!("Recycle Bin operation failed (code {})", result))
    }
}

/// Directory size without following junctions / symlinks, with depth and cycle protection.
fn dir_size(path: &Path) -> u64 {
    fn walk(path: &Path, depth: usize, seen: &mut HashSet<PathBuf>) -> u64 {
        if depth > 64 || !seen.insert(path.to_path_buf()) { return 0 }
        let meta = match std::fs::symlink_metadata(path) {
            Ok(m) => m,
            Err(_) => return 0,
        };
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0) != 0 { return 0 }
        if meta.is_file() { return meta.len() }
        if !meta.is_dir() { return 0 }
        let mut total = 0u64;
        if let Ok(entries) = std::fs::read_dir(path) {
            for e in entries.flatten() {
                let p = e.path();
                if let Ok(m) = std::fs::symlink_metadata(&p) {
                    if (m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0) != 0 { continue }
                    total = total.saturating_add(if m.is_dir() { walk(&p, depth + 1, seen) } else { m.len() });
                }
            }
        }
        total
    }
    walk(path, 0, &mut HashSet::new())
}

/// Whether a normalized lower-case path lies inside one of the directories already deleted
/// in this batch (prevents false failures when both a folder and its children are selected).
pub(crate) fn covered_by_parent(lower: &str, deleted: &[String]) -> bool {
    deleted.iter().any(|p| lower.starts_with(p.as_str()) && lower.as_bytes().get(p.len()) == Some(&b'\\'))
}

/// Batch cleanup: move all items to the Recycle Bin and record per-item results
pub fn cleanup(paths: Vec<String>) -> CleanupResult {
    let mut results = Vec::new();
    let mut succeeded = 0usize;
    let mut failed = 0usize;
    let mut freed = 0u64;
    let mut all_recyclable = true;
    let mut deleted_dirs: Vec<String> = Vec::new();
    let mut succeeded_paths: Vec<String> = Vec::new();
    // Share the reparse-prefix cache across the whole batch: sibling paths in a cleanup
    // list hit the same parent directories, so a per-path cache would repeat thousands of
    // identical symlink_metadata syscalls.
    let mut risk_cache = RiskCache::new();

    for path in paths {
        match is_safe_to_delete_cached(&path, &mut risk_cache) {
            Err(msg) => {
                failed += 1;
                results.push(CleanupItemResult { path, ok: false, message: msg });
            }
            Ok(safe_path) => {
                let lower = safe_path.to_string_lossy().to_lowercase().replace('/', "\\");
                let trimmed = lower.trim_end_matches('\\').to_string();
                if covered_by_parent(&trimmed, &deleted_dirs) { continue }
                let is_dir = safe_path.is_dir();
                let recyclable = recycle_supported(&safe_path);
                let size = dir_size(&safe_path);
                match move_to_recycle_bin(&safe_path) {
                    Ok(()) => {
                        // Only record a deleted directory after the operation actually succeeds;
                        // otherwise a failed parent would suppress valid cleanup of its children.
                        if is_dir { deleted_dirs.push(trimmed); }
                        succeeded += 1;
                        freed = freed.saturating_add(size);
                        all_recyclable &= recyclable;
                        let done_path = safe_path.to_string_lossy().into_owned();
                        succeeded_paths.push(done_path.clone());
                        results.push(CleanupItemResult {
                            path: done_path,
                            ok: true,
                            message: if recyclable {
                                "Moved to Recycle Bin".into()
                            } else {
                                "Permanently deleted (Recycle Bin unavailable on this volume)".into()
                            },
                        });
                    }
                    Err(msg) => {
                        failed += 1;
                        results.push(CleanupItemResult {
                            path: safe_path.to_string_lossy().into_owned(),
                            ok: false, message: msg,
                        });
                    }
                }
            }
        }
    }

    let to_recycle_bin = all_recyclable && succeeded > 0;
    if succeeded > 0 {
        crate::audit::push_undo(succeeded_paths);
        if crate::audit::is_enabled() {
            if let Err(e) = crate::audit::append("cleanup", succeeded, failed, freed, to_recycle_bin, results.clone()) {
                eprintln!("[diskscope] Cleanup audit log failed: {}", e);
            }
        }
    }

    CleanupResult {
        ok: failed == 0,
        succeeded, failed, freed_bytes: freed, items: results,
        to_recycle_bin,
    }
}

/// Risk grading: determine whether a path is safe to clean (called by frontend to disable selection)
pub fn risk_level(path: &str) -> &'static str {
    match is_safe_to_delete(path) {
        Ok(_) => "safe",
        Err(_) => "protected",
    }
}
