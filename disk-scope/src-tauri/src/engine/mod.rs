// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

pub mod mft;
pub mod walker;

use crate::models::*;
use std::time::{SystemTime, UNIX_EPOCH};

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

fn drive_root(drive: &str) -> String {
    let d = drive.trim_end_matches('\\');
    if d.ends_with(':') { format!("{}\\", d) } else { format!("{}:", d) }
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
        file_count: rest_files, mtime: 0, category: FileCategory::Other,
        children: Some(Vec::new()),
    }
}

/// Main scan entry: try MFT direct read first, fall back to recursive traversal on failure
pub fn scan(drive: &str, max_depth: usize, max_files: usize, max_children: usize) -> ScanResult {
    let drive = drive_root(drive);
    let mft_result = mft::scan_mft(&drive, max_files, max_depth, max_children);

    match mft_result {
        Ok(out) => {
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
            // Fallback: recursive traversal
            let (root, top_files, duplicate_groups, ctx, duration) =
                walker::scan_walk(&drive, max_depth, max_files, max_children);
            let type_stats = walker::take_type_stats(&ctx);
            ScanResult {
                meta: ScanMeta {
                    drive: drive.clone(), scanned_at: now_ms(), duration_ms: duration,
                    file_count: ctx.file_count, dir_count: ctx.dir_count,
                    total_bytes: ctx.total_bytes, truncated: ctx.truncated,
                    skipped: ctx.skipped.clone(),
                    engine: "Recursive traversal (fallback)".into(),
                },
                root, type_stats, top_files, duplicate_groups,
            }
        }
    }
}

pub fn list_drives() -> Vec<DriveInfo> {
    let mut out = Vec::new();
    for c in b'A'..=b'Z' {
        let letter = c as char;
        let root = format!("{}:\\", letter);
        let path = std::path::Path::new(&root);
        if !path.exists() { continue }
        let (total, free) = get_disk_space(&root).unwrap_or((0, 0));
        if total == 0 { continue }
        out.push(DriveInfo {
            name: format!("{}:", letter),
            label: format!("Drive {}", letter),
            total, free,
        });
    }
    out
}

#[cfg(windows)]
fn get_disk_space(path: &str) -> Option<(u64, u64)> {
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    use windows::core::PCWSTR;
    let w: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    let mut free_bytes = 0u64;
    let mut total_bytes = 0u64;
    let mut total_free = 0u64;
    unsafe {
        GetDiskFreeSpaceExW(PCWSTR(w.as_ptr()), Some(&mut free_bytes), Some(&mut total_bytes), Some(&mut total_free))
    }.ok()?;
    Some((total_bytes, free_bytes))
}

#[cfg(not(windows))]
fn get_disk_space(_path: &str) -> Option<(u64, u64)> { None }
