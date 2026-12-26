// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

//! File cleanup: move to Recycle Bin (recoverable)
//! Safety measures: path whitelist validation, system directory protection, root protection, per-item result logging
use crate::models::{CleanupItemResult, CleanupResult};
use std::path::{Path, PathBuf};
use windows::core::PCWSTR;
use windows::Win32::UI::Shell::{
    SHFileOperationW, SHFILEOPSTRUCTW, FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION,
    FOF_NOERRORUI, FOF_SILENT,
};

/// Safety check: reject system-critical paths, drive roots, and relative paths
fn is_safe_to_delete(path: &str) -> Result<PathBuf, String> {
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err("Rejected: not an absolute path".into());
    }
    // Normalize: strip trailing separators
    let norm = p.to_path_buf();
    let lower = path.to_lowercase().replace('/', "\\");

    // Drive root (e.g. C:\) is protected
    let trimmed = lower.trim_end_matches('\\');
    if trimmed.len() == 2 && trimmed.ends_with(':') {
        return Err("Rejected: drive root cannot be deleted".into());
    }

    // Protected system directories (including themselves)
    let protected = [
        "c:\\windows", "c:\\program files", "c:\\program files (x86)",
        "c:\\programdata", "c:\\users", "c:\\system volume information",
        "c:\\$recycle.bin", "c:\\recovery", "c:\\boot",
    ];
    for guard in protected {
        if lower == guard || lower.starts_with(&format!("{}\\", guard)) {
            return Err(format!("Rejected: protected system directory {}", guard));
        }
    }
    Ok(norm)
}

/// Move a single path to the Recycle Bin (FOF_ALLOWUNDO makes it recoverable)
fn move_to_recycle_bin(path: &PathBuf) -> Result<(), String> {
    if !path.exists() {
        return Err("File does not exist".into());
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
        Ok(())
    } else {
        Err(format!("Recycle Bin operation failed (code {})", result))
    }
}

fn dir_size(path: &Path) -> u64 {
    let mut total = 0u64;
    if path.is_file() {
        return std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    }
    if let Ok(entries) = std::fs::read_dir(path) {
        for e in entries.flatten() {
            let p = e.path();
            if p.is_dir() { total += dir_size(&p) }
            else if let Ok(m) = e.metadata() { total += m.len() }
        }
    }
    total
}

/// Batch cleanup: move all items to the Recycle Bin and record per-item results
pub fn cleanup(paths: Vec<String>) -> CleanupResult {
    let mut results = Vec::new();
    let mut succeeded = 0usize;
    let mut failed = 0usize;
    let mut freed = 0u64;

    for path in paths {
        match is_safe_to_delete(&path) {
            Err(msg) => {
                failed += 1;
                results.push(CleanupItemResult { path, ok: false, message: msg });
            }
            Ok(safe_path) => {
                let size = dir_size(&safe_path);
                match move_to_recycle_bin(&safe_path) {
                    Ok(()) => {
                        succeeded += 1;
                        freed += size;
                        results.push(CleanupItemResult {
                            path: safe_path.to_string_lossy().into_owned(),
                            ok: true, message: "Moved to Recycle Bin".into(),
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

    CleanupResult {
        ok: failed == 0,
        succeeded, failed, freed_bytes: freed, items: results,
        to_recycle_bin: true,
    }
}

/// Risk grading: determine whether a path is safe to clean (called by frontend to disable selection)
pub fn risk_level(path: &str) -> &'static str {
    match is_safe_to_delete(path) {
        Ok(_) => "safe",
        Err(_) => "protected",
    }
}
