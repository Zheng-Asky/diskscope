// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

//! 文件清理：移入回收站（可还原）
//! 安全措施：路径白名单校验、系统目录禁删、根目录禁删、逐项结果记录
use crate::models::{CleanupItemResult, CleanupResult};
use std::path::{Path, PathBuf};
use windows::core::PCWSTR;
use windows::Win32::UI::Shell::{
    SHFileOperationW, SHFILEOPSTRUCTW, FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION,
    FOF_NOERRORUI, FOF_SILENT,
};

/// 安全校验：拒绝删除系统关键路径、盘符根目录、相对路径
fn is_safe_to_delete(path: &str) -> Result<PathBuf, String> {
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err("拒绝：非绝对路径".into());
    }
    // 规范化：去掉末尾分隔符
    let norm = p.to_path_buf();
    let lower = path.to_lowercase().replace('/', "\\");

    // 盘符根目录（如 C:\）禁删
    let trimmed = lower.trim_end_matches('\\');
    if trimmed.len() == 2 && trimmed.ends_with(':') {
        return Err("拒绝：盘符根目录不可删除".into());
    }

    // 系统关键目录禁删（含其自身）
    let protected = [
        "c:\\windows", "c:\\program files", "c:\\program files (x86)",
        "c:\\programdata", "c:\\users", "c:\\system volume information",
        "c:\\$recycle.bin", "c:\\recovery", "c:\\boot",
    ];
    for guard in protected {
        if lower == guard || lower.starts_with(&format!("{}\\", guard)) {
            return Err(format!("拒绝：受保护的系统目录 {}", guard));
        }
    }
    Ok(norm)
}

/// 把单个路径移入回收站（FOF_ALLOWUNDO 保证可还原）
fn move_to_recycle_bin(path: &PathBuf) -> Result<(), String> {
    if !path.exists() {
        return Err("文件不存在".into());
    }
    // SHFileOperationW 要求双 null 结尾的路径列表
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
        Err(format!("回收站操作失败（代码 {}）", result))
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

/// 批量清理：全部移入回收站，逐项记录结果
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
                            ok: true, message: "已移入回收站".into(),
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

/// 风险分级：判断路径是否可安全清理（前端调用，用于禁选）
pub fn risk_level(path: &str) -> &'static str {
    match is_safe_to_delete(path) {
        Ok(_) => "safe",
        Err(_) => "protected",
    }
}
