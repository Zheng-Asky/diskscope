// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

//! Recursive traversal fallback engine (used when MFT is unavailable)
//! Mirrors the Node prototype logic: directory walk, category aggregation, top N, duplicate pre-filter
use crate::models::{FileCategory, FileNode, TopFile};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

pub(crate) fn is_excluded(lower_name: &str) -> bool {
    crate::policy::is_excluded(lower_name)
}

pub struct Ctx {
    pub(crate) nodes: usize,
    pub(crate) dir_count: u64,
    pub(crate) file_count: u64,
    pub(crate) total_bytes: u64,
    pub(crate) truncated: bool,
    pub(crate) skipped: Vec<String>,
    pub(crate) type_stats: HashMap<FileCategory, (u64, u64)>,
    pub(crate) top_files: Vec<TopFile>,
    pub(crate) by_size: HashMap<u64, Vec<(String, String)>>,
    pub(crate) canceled: bool,
    control: Option<Arc<super::ScanControl>>,
    emit: Option<Arc<dyn Fn(u64, u64, &super::ScanControl) + Send + Sync>>,
}

impl Ctx {
    fn check_cancel(&mut self) -> bool {
        if let Some(c) = &self.control {
            // Fast atomic check avoids taking the pause mutex on every traversed entry.
            if c.is_paused() { c.wait_if_paused() }
            if c.canceled() {
                self.canceled = true;
                return true
            }
        }
        false
    }
    fn emit(&self) {
        if let (Some(c), Some(f)) = (&self.control, &self.emit) {
            f(self.file_count, self.total_bytes, c);
        }
    }
}

/// Record one file's contribution to volume-wide statistics, top files, and duplicate candidates.
fn record_file(full: &Path, fname: &str, size: u64, mtime: u64, atime: u64, cat: FileCategory, ctx: &mut Ctx) {
    let fpath = full.to_string_lossy().into_owned();
    ctx.file_count += 1;
    ctx.total_bytes = ctx.total_bytes.saturating_add(size);
    let s = ctx.type_stats.entry(cat).or_insert((0, 0));
    s.0 = s.0.saturating_add(size);
    s.1 += 1;
    if size >= 50 * 1024 * 1024 {
        ctx.top_files.push(TopFile { path: fpath.clone(), name: fname.into(), size, category: cat, mtime, atime });
    }
    if size >= 1024 * 1024 {
        ctx.by_size.entry(size).or_default().push((fname.into(), fpath));
    }
}

/// Sum a subtree beyond max_depth without materializing FileNode children, so volume totals,
/// category stats, largest files, and duplicate candidates stay accurate.
fn walk_bounded(dir: &Path, depth: usize, ctx: &mut Ctx, max_files: usize) -> (u64, u64, u64, u64) {
    if depth > 64 || ctx.nodes >= max_files { ctx.truncated = true; return (0, 0, 0, 0) }
    let entries = match fs::read_dir(dir) { Ok(e) => e, Err(_) => return (0, 0, 0, 0) };
    let mut total = 0u64;
    let mut files = 0u64;
    let mut mtime = 0u64;
    let mut atime = 0u64;
    for entry in entries.flatten() {
        if ctx.check_cancel() { break }
        if ctx.nodes >= max_files { ctx.truncated = true; break }
        let fname = entry.file_name().to_string_lossy().into_owned();
        let lower = fname.to_lowercase();
        if is_excluded(&lower) { continue }
        let full = entry.path();
        ctx.nodes += 1;
        if ctx.nodes % 400 == 0 { ctx.emit() }
        let ft = match entry.file_type() { Ok(t) => t, Err(_) => continue };
        if ft.is_dir() {
            let (t, f, m, a) = walk_bounded(&full, depth + 1, ctx, max_files);
            total = total.saturating_add(t);
            files = files.saturating_add(f);
            mtime = mtime.max(m);
            atime = atime.max(a);
        } else if ft.is_file() {
            let meta = match entry.metadata() { Ok(m) => m, Err(_) => continue };
            let size = meta.len();
            let (mt, at) = file_times(&meta);
            let ext = full.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_default();
            let cat = FileCategory::from_ext(&ext);
            record_file(&full, &fname, size, mt, at, cat, ctx);
            total = total.saturating_add(size);
            files += 1;
            mtime = mtime.max(mt);
            atime = atime.max(at);
        }
    }
    (total, files, mtime, atime)
}

/// Extract (modified, last access) in Unix ms; access updates may be disabled on NTFS,
/// so fall back to the modification time when no usable access timestamp is present.
fn file_times(meta: &std::fs::Metadata) -> (u64, u64) {
    let ms = |t: std::io::Result<std::time::SystemTime>| t.ok()
        .and_then(|v| v.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let mtime = ms(meta.modified());
    let atime = ms(meta.accessed());
    (mtime, if atime > 0 { atime } else { mtime })
}

fn walk(dir: &Path, depth: usize, ctx: &mut Ctx, max_depth: usize, max_files: usize) -> Option<FileNode> {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) => {
            if ctx.skipped.len() < 200 {
                ctx.skipped.push(format!("{} ({})", dir.display(), e));
            }
            return None;
        }
    };
    let name = dir.file_name().map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| dir.to_string_lossy().into_owned());
    let path_str = dir.to_string_lossy().into_owned();
    let mut node = FileNode {
        id: path_str.clone(), name, path: path_str, node_type: "dir".into(),
        size: 0, total: 0, file_count: 0, mtime: 0, atime: 0, category: FileCategory::Other,
        children: Some(Vec::new()),
    };
    ctx.dir_count += 1;

    for entry in entries.flatten() {
        if ctx.check_cancel() { return None }
        if ctx.nodes >= max_files { ctx.truncated = true; break }
        let fname = entry.file_name().to_string_lossy().into_owned();
        let lower = fname.to_lowercase();
        if is_excluded(&lower) { continue }
        let full = entry.path();
        ctx.nodes += 1;
        if ctx.nodes % 400 == 0 { ctx.emit() }

        let ft = match entry.file_type() { Ok(t) => t, Err(_) => continue };
        if ft.is_dir() {
            if depth + 1 > max_depth {
                ctx.truncated = true;
                let (t, f, m, a) = walk_bounded(&full, depth + 1, ctx, max_files);
                node.total = node.total.saturating_add(t);
                node.file_count = node.file_count.saturating_add(f);
                node.mtime = node.mtime.max(m);
                node.atime = node.atime.max(a);
                continue
            }
            if let Some(child) = walk(&full, depth + 1, ctx, max_depth, max_files) {
                node.total = node.total.saturating_add(child.total);
                node.file_count = node.file_count.saturating_add(child.file_count);
                node.mtime = node.mtime.max(child.mtime);
                node.atime = node.atime.max(child.atime);
                node.children.as_mut().unwrap().push(child);
            }
        } else if ft.is_file() {
            let meta = match entry.metadata() { Ok(m) => m, Err(_) => continue };
            let size = meta.len();
            let ext = full.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_default();
            let cat = FileCategory::from_ext(&ext);
            let (mtime, atime) = file_times(&meta);
            let fpath = full.to_string_lossy().into_owned();
            node.total = node.total.saturating_add(size);
            node.file_count += 1;
            node.mtime = node.mtime.max(mtime);
            node.atime = node.atime.max(atime);
            node.children.as_mut().unwrap().push(FileNode {
                id: fpath.clone(), name: fname.clone(), path: fpath.clone(),
                node_type: "file".into(), size, total: size, file_count: 1,
                mtime, atime, category: cat, children: None,
            });
            record_file(&full, &fname, size, mtime, atime, cat, ctx);
        }
    }
    Some(node)
}

fn prune(node: &mut FileNode, max_children: usize) {
    if let Some(ref mut kids) = node.children {
        if kids.is_empty() { return }
        kids.sort_by(|a, b| b.total.cmp(&a.total));
        if kids.len() > max_children {
            let rest: Vec<FileNode> = kids.split_off(max_children);
            kids.push(super::make_virtual_node(&node.path, rest));
        }
        for c in kids.iter_mut() { prune(c, max_children) }
    }
}

pub fn scan_walk_control(
    root_path: &str, max_depth: usize, max_files: usize, max_children: usize,
    control: Option<Arc<super::ScanControl>>, sink: Option<super::ProgressSink>,
) -> Option<(FileNode, Vec<TopFile>, Vec<crate::models::DuplicateGroup>, Ctx, u64)> {
    let started = Instant::now();
    let drive = root_path.to_string();
    let sink: Option<Arc<dyn Fn(u64, u64, &super::ScanControl) + Send + Sync>> = sink.map(|s| {
        let cb: Arc<dyn Fn(u64, u64, &super::ScanControl) + Send + Sync> =
            Arc::new(move |files, bytes, c: &super::ScanControl| c.emit(&drive, "traversing", files, bytes, Some(s.as_ref())));
        cb
    });
    let mut ctx = Ctx {
        nodes: 0, dir_count: 0, file_count: 0, total_bytes: 0, truncated: false,
        skipped: Vec::new(), type_stats: HashMap::new(), top_files: Vec::new(),
        by_size: HashMap::new(), canceled: false, control, emit: sink,
    };
    let mut root = walk(Path::new(root_path), 0, &mut ctx, max_depth, max_files)
        .unwrap_or_else(|| FileNode {
            id: root_path.into(), name: root_path.into(), path: root_path.into(),
            node_type: "dir".into(), size: 0, total: 0, file_count: 0, mtime: 0, atime: 0,
            category: FileCategory::Other, children: Some(Vec::new()),
        });
    prune(&mut root, max_children);
    ctx.top_files.sort_by(|a, b| b.size.cmp(&a.size));
    ctx.top_files.truncate(100);

    let mut dups = Vec::new();
    for (size, items) in &ctx.by_size {
        if *size < 1024 * 1024 || items.len() < 2 { continue }
        let mut by_name: HashMap<&str, Vec<String>> = HashMap::new();
        for (name, path) in items {
            by_name.entry(name.as_str()).or_default().push(path.clone());
        }
        for (name, files) in by_name {
            if files.len() >= 2 {
                dups.push(crate::models::DuplicateGroup {
                    hash: format!("{}:{}", size, name), size: *size, files,
                });
            }
        }
    }
    dups.sort_by(|a, b| b.size.saturating_mul(b.files.len() as u64 - 1)
        .cmp(&a.size.saturating_mul(a.files.len() as u64 - 1)));
    dups.truncate(50);

    let duration = started.elapsed().as_millis() as u64;
    if ctx.canceled { None } else { Some((root, ctx.top_files.clone(), dups, ctx, duration)) }
}

pub fn take_type_stats(ctx: &Ctx) -> Vec<crate::models::TypeStat> {
    let mut v: Vec<crate::models::TypeStat> = ctx.type_stats.iter()
        .map(|(cat, (bytes, count))| crate::models::TypeStat { category: *cat, bytes: *bytes, count: *count })
        .collect();
    v.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    v
}
