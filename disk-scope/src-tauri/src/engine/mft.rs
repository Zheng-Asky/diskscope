// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

//! NTFS MFT direct-read engine (same approach as WizTree)
//! How it works: open volume \\.\X: with administrator privileges, use FSCTL_GET_NTFS_VOLUME_DATA to get
//! the $MFT starting cluster, bytes per record, and valid length; read the entire MFT data area sequentially in batches,
//! parse $STANDARD_INFORMATION / $FILE_NAME / $DATA attributes of each FILE record,
//! and rebuild the directory tree. Compared with per-directory traversal, it avoids recursion and massive syscalls.
//!
//! Returns Err without administrator privileges; engine::scan automatically falls back to recursive traversal.
use crate::models::{DuplicateGroup, FileCategory, FileNode, TopFile};
use std::collections::{HashMap, HashSet};
use std::time::Instant;
use windows::Win32::Foundation::GENERIC_READ;
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_IO_PRIORITY_HINT_INFO, FILE_SHARE_READ,
    FILE_SHARE_WRITE, FileIoPriorityHintInfo, IoPriorityHintLow, OPEN_EXISTING,
    SetFileInformationByHandle, SetFilePointerEx, ReadFile,
};
use windows::Win32::System::IO::DeviceIoControl;
use windows::core::PCWSTR;

const FSCTL_GET_NTFS_VOLUME_DATA: u32 = 0x000900c8;
const MAX_TREE_DEPTH: usize = 64;
const MIN_RECORD_SIZE: u64 = 256;
const MAX_RECORD_SIZE: u64 = 1024 * 1024;

// NTFS_VOLUME_DATA_BUFFER (MS-FSCC 2.1.2), first 96 bytes
#[repr(C)]
#[derive(Clone, Copy)]
struct NtfsVolumeData {
    volume_serial_number: u64,
    number_sectors: u64,
    total_clusters: u64,
    free_clusters: u64,
    total_reserved: u64,
    bytes_per_sector: u32,
    bytes_per_cluster: u32,
    bytes_per_mft_record: u32,
    clusters_per_mft_record: u32,
    mft_valid_data_length: u64,
    mft_start_lcn: u64,
    mft2_start_lcn: u64,
    mft_zone_start: u64,
    mft_zone_end: u64,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn filetime_to_unix_ms(ft: i64) -> u64 {
    if ft <= 0 { return 0 }
    const TICKS_TO_UNIX: i64 = 116444736000000000;
    let ticks = ft - TICKS_TO_UNIX;
    if ticks < 0 { return 0 }
    (ticks / 10_000) as u64
}

#[derive(Debug)]
pub struct MftEntry {
    pub file_ref: u64,
    pub parent_ref: u64,
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub mtime: u64,
    pub atime: u64,
}

/// Fix the USA (Update Sequence Array) of an MFT record into a caller-owned buffer.
/// Sector size is derived from record_size / (usa_count - 1) so 4Kn volumes work correctly.
/// Reusing `out` across records avoids one heap allocation and 1 KiB copy per MFT record.
fn fixup_record_into(record: &[u8], out: &mut Vec<u8>) -> bool {
    if record.len() < 48 || &record[0..4] != b"FILE" { return false }
    let usa_offset = u16::from_le_bytes([record[4], record[5]]) as usize;
    let usa_count = u16::from_le_bytes([record[6], record[7]]) as usize;
    if usa_count < 2 || usa_count > 64 { return false }
    let usa_bytes = usa_count * 2;
    if usa_offset < 48 || usa_offset + usa_bytes > record.len() { return false }

    let sectors = usa_count - 1;
    if record.len() % sectors != 0 { return false }
    let sector_size = record.len() / sectors;
    if sector_size < 512 || sector_size % 512 != 0 { return false }

    let usa_seq = u16::from_le_bytes([record[usa_offset], record[usa_offset + 1]]);
    // Validate all sector tails before copying so malformed records allocate nothing.
    for i in 0..sectors {
        let end = (i + 1) * sector_size - 2;
        let fixup_pos = usa_offset + 2 + i * 2;
        if end + 2 > record.len() || fixup_pos + 2 > record.len() { return false }
        if u16::from_le_bytes([record[end], record[end + 1]]) != usa_seq { return false }
    }
    out.clear();
    out.extend_from_slice(record);
    // USA[0] is the sequence number; each following 2 bytes hold the original last 2 bytes of the sector.
    for i in 0..sectors {
        let end = (i + 1) * sector_size - 2;
        let fixup_pos = usa_offset + 2 + i * 2;
        out[end] = record[fixup_pos];
        out[end + 1] = record[fixup_pos + 1];
    }
    true
}

fn fixup_record(record: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    if fixup_record_into(record, &mut out) { out } else { Vec::new() }
}

/// Parse one MFT FILE record: extract filename, parent reference, size, timestamp, and directory flag.
/// Every attribute read is bounds-checked so malformed records are skipped instead of panicking.
fn parse_file_record(buf: &[u8], record_num: u64) -> Option<MftEntry> {
    if buf.len() < 48 || &buf[0..4] != b"FILE" { return None }
    let flags = u16::from_le_bytes([buf[22], buf[23]]);
    let in_use = (flags & 0x0001) != 0;
    let is_dir = (flags & 0x0002) != 0;
    if !in_use { return None }

    let first_attr = u16::from_le_bytes([buf[20], buf[21]]) as usize;
    if first_attr < 48 || first_attr >= buf.len() { return None }
    let mut offset = first_attr;
    let mut name: Option<String> = None;
    let mut parent_ref = 0u64;
    let mut mtime = 0u64;
    let mut atime = 0u64;
    let mut data_size = 0u64;

    while offset + 16 <= buf.len() {
        let attr_type = u32::from_le_bytes(buf[offset..offset+4].try_into().ok()?);
        if attr_type == 0xFFFFFFFF { break }
        let attr_len = u32::from_le_bytes(buf[offset+4..offset+8].try_into().ok()?) as usize;
        if attr_len < 16 || attr_len > buf.len() - offset { break }
        let non_resident = buf[offset + 8] != 0;
        let name_len = buf[offset + 9] as usize;

        // Only process unnamed attributes
        if name_len == 0 {
            match attr_type {
                0x10 => { // $STANDARD_INFORMATION
                    if !non_resident && offset + 22 <= buf.len() {
                        let content_off = u16::from_le_bytes([buf[offset+20], buf[offset+21]]) as usize;
                        let c = offset.checked_add(content_off)?;
                        // Content layout: +0x00 created, +0x08 last write, +0x10 MFT changed,
                        // +0x18 last access (FILETIME, 8 bytes each).
                        if content_off >= 24 && c + 0x20 <= buf.len() {
                            let ft_write = i64::from_le_bytes(buf[c+0x08..c+0x10].try_into().ok()?);
                            let ft_read = i64::from_le_bytes(buf[c+0x18..c+0x20].try_into().ok()?);
                            mtime = filetime_to_unix_ms(ft_write);
                            atime = filetime_to_unix_ms(ft_read);
                        }
                    }
                }
                0x30 => { // $FILE_NAME
                    if !non_resident && offset + 22 <= buf.len() {
                        let content_off = u16::from_le_bytes([buf[offset+20], buf[offset+21]]) as usize;
                        let c = offset.checked_add(content_off)?;
                        if content_off >= 24 && c + 66 <= buf.len() {
                            let parent = u64::from_le_bytes(buf[c..c+8].try_into().ok()?);
                            let ns = buf[c + 64]; // name space
                            let nlen = buf[c + 65] as usize;
                            let nstart = c + 66;
                            if nlen <= 255 && nstart + nlen * 2 <= buf.len() {
                                let w: Vec<u16> = buf[nstart..nstart+nlen*2]
                                    .chunks_exact(2)
                                    .map(|x| u16::from_le_bytes([x[0], x[1]]))
                                    .collect();
                                let nm = String::from_utf16_lossy(&w);
                                // Prefer Win32 (ns=1) or Win32&DOS (ns=3) to avoid DOS 8.3 short names
                                let prefer = ns == 1 || ns == 3;
                                if name.is_none() || (prefer && !nm.contains('~')) {
                                    name = Some(nm);
                                    parent_ref = parent;
                                }
                            }
                        }
                    }
                }
                0x80 => { // $DATA
                    if non_resident {
                        // Non-resident header: allocated size at +0x28, real data size at +0x30.
                        if offset + 0x38 <= buf.len() {
                            data_size = u64::from_le_bytes(buf[offset+0x30..offset+0x38].try_into().ok()?);
                        }
                    } else if offset + 0x14 <= buf.len() {
                        let content_len = u32::from_le_bytes(buf[offset+0x10..offset+0x14].try_into().ok()?);
                        let c = offset + 0x14;
                        if (content_len as usize) <= buf.len() - c {
                            data_size = content_len as u64;
                        }
                    }
                }
                _ => {}
            }
        }
        offset += attr_len;
    }

    let name = name?;
    // Filter system metadata files and meaningless records
    if name.starts_with('$') && name != "$MFT" { return None }
    Some(MftEntry {
        file_ref: record_num,
        parent_ref: parent_ref & 0x0000_FFFF_FFFF_FFFF,
        name,
        is_dir,
        size: if is_dir { 0 } else { data_size },
        mtime,
        atime,
    })
}

/// One contiguous extent of the $MFT file on disk (data run from MFT record 0).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MftRun {
    /// Logical offset inside the $MFT file, in bytes.
    pub logical_offset: u64,
    /// Physical volume offset, in bytes (0 for sparse runs).
    pub physical_offset: u64,
    /// Extent length, in bytes.
    pub length: u64,
}

/// Parse non-resident $DATA data runs from MFT file record 0.
/// On long-used NTFS volumes $MFT is fragmented, so a single linear read from
/// mft_start_lcn would return garbage or miss records. Returns None on malformed input
/// so the caller can fall back to the linear layout.
pub(crate) fn parse_mft_runs(record: &[u8], cluster_bytes: u64) -> Option<Vec<MftRun>> {
    if record.len() < 48 || &record[0..4] != b"FILE" || cluster_bytes == 0 { return None }
    let first_attr = u16::from_le_bytes([record[20], record[21]]) as usize;
    if first_attr < 48 || first_attr >= record.len() { return None }
    let mut offset = first_attr;
    while offset + 16 <= record.len() {
        let attr_type = u32::from_le_bytes(record[offset..offset+4].try_into().ok()?);
        if attr_type == 0xFFFFFFFF { break }
        let attr_len = u32::from_le_bytes(record[offset+4..offset+8].try_into().ok()?) as usize;
        if attr_len < 16 || attr_len > record.len() - offset { break }
        if attr_type == 0x80 && record[offset + 8] != 0 {
            // Non-resident attribute header carries the runlist offset at +0x20 (typically 0x40).
            let content_off = u16::from_le_bytes([record[offset+0x20], record[offset+0x21]]) as usize;
            let content_end = offset + attr_len;
            let mut p = offset.checked_add(content_off)?;
            if content_off < 0x40 || p >= content_end { return None }
            let mut lcn: i64 = 0;
            let mut logical = 0u64;
            let mut runs = Vec::new();
            while p < content_end {
                let header = record[p];
                p += 1;
                if header == 0 { break }
                let len_bytes = (header & 0x0F) as usize;
                let off_bytes = ((header >> 4) & 0x0F) as usize;
                if len_bytes == 0 || len_bytes > 8 || off_bytes > 8 || p + len_bytes + off_bytes > content_end {
                    return None
                }
                let mut len_clusters = 0u64;
                for i in 0..len_bytes { len_clusters |= (record[p + i] as u64) << (8 * i); }
                p += len_bytes;
                let mut off_delta = 0i64;
                if off_bytes > 0 {
                    let mut raw = 0u64;
                    for i in 0..off_bytes { raw |= (record[p + i] as u64) << (8 * i); }
                    let shift = 64 - off_bytes * 8;
                    off_delta = ((raw << shift) as i64) >> shift;
                    p += off_bytes;
                }
                let byte_len = len_clusters.checked_mul(cluster_bytes)?;
                if off_delta != 0 {
                    lcn = lcn.checked_add(off_delta)?;
                    if lcn < 0 { return None }
                    runs.push(MftRun {
                        logical_offset: logical,
                        physical_offset: (lcn as u64).checked_mul(cluster_bytes)?,
                        length: byte_len,
                    });
                }
                logical = logical.checked_add(byte_len)?;
            }
            return if runs.is_empty() { None } else { Some(runs) };
        }
        offset += attr_len;
    }
    None
}

/// Parse a batch of MFT records. USA fixup and attribute decoding are CPU-bound and stateless,
/// so large chunks are split across scoped worker threads (small chunks stay serial to avoid
/// thread-spawn overhead). Output order is preserved by joining ranges in order.
fn parse_records_parallel(buf: &[u8], record_size: usize, start_ref: u64, count: usize) -> Vec<MftEntry> {
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2).clamp(1, 8);
    if count < 512 || threads <= 1 {
        let mut fixed = Vec::with_capacity(record_size);
        return (0..count).filter_map(|i| {
            let s = i * record_size;
            let e = s + record_size;
            if e > buf.len() { return None }
            if !fixup_record_into(&buf[s..e], &mut fixed) { return None }
            parse_file_record(&fixed, start_ref + i as u64)
        }).collect();
    }
    let stride = (count + threads - 1) / threads;
    std::thread::scope(|scope| {
        let workers: Vec<_> = (0..threads).map(|t| {
            let from = (t * stride).min(count);
            let to = ((t + 1) * stride).min(count);
            scope.spawn(move || {
                let mut out = Vec::new();
                let mut fixed = Vec::with_capacity(record_size);
                for i in from..to {
                    let s = i * record_size;
                    let e = s + record_size;
                    if e > buf.len() { break }
                    if !fixup_record_into(&buf[s..e], &mut fixed) { continue }
                    if let Some(entry) = parse_file_record(&fixed, start_ref + i as u64) {
                        out.push(entry);
                    }
                }
                out
            })
        }).collect();
        let mut all = Vec::with_capacity(count);
        for w in workers { all.extend(w.join().unwrap_or_default()); }
        all
    })
}

/// Direct MFT read: batch-read the $MFT data area, honoring its runlist when fragmented.
fn read_mft(volume: &str, control: Option<&super::ScanControl>,
            emit: &dyn Fn(&str, u64, u64)) -> Result<Vec<MftEntry>, String> {
    let path = format!(r"\\.\{}", volume.trim_end_matches('\\'));
    let wpath = wide(&path);
    let handle = unsafe {
        CreateFileW(
            PCWSTR(wpath.as_ptr()),
            GENERIC_READ.0,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            None,
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL,
            None,
        )
    }.map_err(|e| format!("Failed to open volume {} (administrator privileges required): {}", path, e))?;
    if handle.is_invalid() { return Err("Invalid volume handle".into()) }
    // Best-effort low I/O priority: keep the foreground responsive during a full MFT read.
    unsafe {
        let hint = FILE_IO_PRIORITY_HINT_INFO { PriorityHint: IoPriorityHintLow };
        let _ = SetFileInformationByHandle(
            handle, FileIoPriorityHintInfo,
            &hint as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<FILE_IO_PRIORITY_HINT_INFO>() as u32,
        );
    }

    // Retrieve volume layout
    let mut vd: NtfsVolumeData = unsafe { std::mem::zeroed() };
    let mut ret = 0u32;
    let ok = unsafe {
        DeviceIoControl(
            handle,
            FSCTL_GET_NTFS_VOLUME_DATA,
            None, 0,
            Some(&mut vd as *mut _ as *mut std::ffi::c_void),
            std::mem::size_of::<NtfsVolumeData>() as u32,
            Some(&mut ret),
            None::<*mut windows::Win32::System::IO::OVERLAPPED>,
        )
    };
    if ok.is_err() {
        unsafe { let _ = windows::Win32::Foundation::CloseHandle(handle); }
        return Err("FSCTL_GET_NTFS_VOLUME_DATA failed".into());
    }
    let record_size = vd.bytes_per_mft_record as u64;
    if vd.bytes_per_cluster == 0
        || record_size < MIN_RECORD_SIZE
        || record_size > MAX_RECORD_SIZE
        || record_size % 8 != 0
        || vd.mft_valid_data_length == 0
        || vd.mft_start_lcn.checked_mul(vd.bytes_per_cluster as u64).is_none()
    {
        unsafe { let _ = windows::Win32::Foundation::CloseHandle(handle); }
        return Err("Invalid volume layout".into());
    }

    let mft_offset = vd.mft_start_lcn * vd.bytes_per_cluster as u64;
    let total_records = vd.mft_valid_data_length / record_size;

    // Read MFT record 0 for the $DATA runlist; fragmented $MFT is common on long-used volumes.
    let mut first_record = vec![0u8; record_size as usize];
    let mut read_first = 0u32;
    let first_ok = unsafe {
        SetFilePointerEx(handle, mft_offset as i64, None, windows::Win32::Storage::FileSystem::FILE_BEGIN).is_ok()
            && ReadFile(handle, Some(&mut first_record), Some(&mut read_first), None).is_ok()
            && read_first as u64 == record_size
    };
    let runs = if first_ok {
        let fixed = fixup_record(&first_record);
        if fixed.is_empty() { None } else { parse_mft_runs(&fixed, vd.bytes_per_cluster as u64) }
    } else { None };

    // Read plan: (physical disk start, first MFT record number, record count).
    let plan: Vec<(u64, u64, u64)> = match runs {
        Some(runs) => {
            let mut p = Vec::new();
            for run in runs {
                let start = run.logical_offset / record_size;
                let end = (run.logical_offset.saturating_add(run.length).min(vd.mft_valid_data_length)) / record_size;
                if end <= start || start >= total_records { continue }
                let skip = run.logical_offset - start * record_size;
                p.push((run.physical_offset.saturating_add(skip), start, end - start));
            }
            p
        }
        None => vec![(mft_offset, 0, total_records)],
    };

    // Batch read: 4MB per chunk, covering multiple records
    let chunk_records = ((4 * 1024 * 1024) / record_size as usize).max(1);
    let mut buf = vec![0u8; chunk_records * record_size as usize];
    let mut entries = Vec::new();

    for (disk_start, record_start, record_count) in plan {
        let mut local = 0u64;
        while local < record_count {
            if let Some(c) = control { c.wait_if_paused() }
            if control.map(|c| c.canceled()).unwrap_or(false) {
                unsafe { let _ = windows::Win32::Foundation::CloseHandle(handle); }
                return Err("MFT scan cancelled".into());
            }
            let this_chunk = ((record_count - local) as usize).min(chunk_records);
            let bytes = this_chunk * record_size as usize;

            let pos = (disk_start + local * record_size) as i64;
            let mut read_bytes = 0u32;
            unsafe {
                if SetFilePointerEx(handle, pos, None, windows::Win32::Storage::FileSystem::FILE_BEGIN).is_err() { break }
                if ReadFile(handle, Some(&mut buf[..bytes]), Some(&mut read_bytes), None).is_err() { break }
            }
            let valid_records = (read_bytes as usize / record_size as usize).min(this_chunk);
            entries.extend(parse_records_parallel(
                &buf[..valid_records * record_size as usize],
                record_size as usize, record_start + local, valid_records,
            ));
            local += this_chunk as u64;
            emit("reading-mft", record_start + local, entries.len() as u64);
        }
    }

    unsafe { let _ = windows::Win32::Foundation::CloseHandle(handle); }
    if entries.is_empty() { Err("MFT parsing returned no results".into()) } else { Ok(entries) }
}

pub struct MftScanOutput {
    pub root: FileNode,
    pub top_files: Vec<TopFile>,
    pub duplicate_groups: Vec<DuplicateGroup>,
    pub file_count: u64,
    pub dir_count: u64,
    pub duration_ms: u64,
    pub truncated: bool,
    pub engine_label: String,
}

/// Remove excluded directories AND all their descendants, plus NTFS metadata system files.
/// Dropping only the excluded directory records left their children orphaned, which were then
/// attached to the drive root with fabricated paths (`C:\<filename>`).
pub(crate) fn prune_excluded(entries: Vec<MftEntry>) -> Vec<MftEntry> {
    let mut excluded: HashSet<u64> = entries.iter()
        .filter(|e| (e.file_ref < 16 && e.file_ref != 5)
            || (e.is_dir && crate::policy::is_excluded(&e.name.to_lowercase())))
        .map(|e| e.file_ref)
        .collect();
    if excluded.is_empty() { return entries }
    let mut children_by_parent: HashMap<u64, Vec<u64>> = HashMap::new();
    for e in &entries {
        children_by_parent.entry(e.parent_ref).or_default().push(e.file_ref);
    }
    let mut stack: Vec<u64> = excluded.iter().copied().collect();
    while let Some(p) = stack.pop() {
        if let Some(kids) = children_by_parent.get(&p) {
            for &k in kids {
                if excluded.insert(k) { stack.push(k) }
            }
        }
    }
    entries.into_iter().filter(|e| !excluded.contains(&e.file_ref)).collect()
}

/// Build duplicate pre-filter groups from size + name buckets.
fn collect_duplicates(by_size: &HashMap<u64, Vec<(String, String)>>) -> Vec<DuplicateGroup> {
    let mut dups = Vec::new();
    for (size, items) in by_size {
        if *size < 1024 * 1024 || items.len() < 2 { continue }
        let mut by_name: HashMap<&str, Vec<String>> = HashMap::new();
        for (name, path) in items { by_name.entry(name.as_str()).or_default().push(path.clone()) }
        for (name, files) in by_name {
            if files.len() >= 2 {
                dups.push(DuplicateGroup { hash: format!("{}:{}", size, name), size: *size, files });
            }
        }
    }
    dups.sort_by(|a, b| b.size.saturating_mul(b.files.len() as u64 - 1)
        .cmp(&a.size.saturating_mul(a.files.len() as u64 - 1)));
    dups.truncate(50);
    dups
}

/// Rebuild the directory tree from MFT records with cycle, depth, and child-count protection.
fn build_tree(
    entries: Vec<MftEntry>, drive: &str, max_depth: usize, max_children: usize, max_files: usize,
) -> (FileNode, Vec<TopFile>, Vec<DuplicateGroup>, u64, u64, bool) {
    // Apply the same exclusion policy as the recursive fallback engine, including descendants.
    let entries = prune_excluded(entries);
    // Hard links share one MFT file record (with multiple $FILE_NAME attributes). Count each
    // file_ref at most once so a hard-linked file never inflates volume or duplicate totals.
    let mut seen_files = HashSet::new();
    let entries: Vec<MftEntry> = entries.into_iter()
        .filter(|e| e.is_dir || seen_files.insert(e.file_ref))
        .collect();
    if entries.is_empty() {
        return (FileNode {
            id: drive.into(), name: drive.into(), path: drive.into(), node_type: "dir".into(),
            size: 0, total: 0, file_count: 0, mtime: 0, atime: 0, category: FileCategory::Other,
            children: Some(Vec::new()),
        }, Vec::new(), Vec::new(), 0, 0, false);
    }
    // Prefer the well-known root directory record (file_ref 5), then self-referencing records.
    let root_idx = entries.iter().position(|e| e.file_ref == 5)
        .or_else(|| entries.iter().position(|e| e.file_ref == e.parent_ref));
    let root_idx = match root_idx {
        Some(i) => i,
        None => {
            // No root record: synthesize a drive root and attach all entries as its children,
            // applying the same child-count pruning and duplicate pre-filter as the normal path.
            let mut kids = Vec::new();
            let mut top = Vec::new();
            let mut by_size: HashMap<u64, Vec<(String, String)>> = HashMap::new();
            let mut total = 0u64;
            let mut file_count = 0u64;
            let dir_count = entries.iter().filter(|e| e.is_dir).count() as u64;
            for e in &entries {
                if !e.is_dir && file_count >= max_files as u64 { continue }
                let path = format!("{}\\{}", drive.trim_end_matches('\\'), e.name);
                let ext = std::path::Path::new(&e.name).extension()
                    .map(|x| x.to_string_lossy().into_owned()).unwrap_or_default();
                let cat = if e.is_dir { FileCategory::Other } else { FileCategory::from_ext(&ext) };
                if !e.is_dir && e.size >= 50 * 1024 * 1024 {
                    top.push(TopFile { path: path.clone(), name: e.name.clone(), size: e.size, category: cat, mtime: e.mtime, atime: e.atime });
                }
                if !e.is_dir && e.size >= 1024 * 1024 {
                    by_size.entry(e.size).or_default().push((e.name.clone(), path.clone()));
                }
                total = total.saturating_add(e.size);
                file_count += if e.is_dir { 0 } else { 1 };
                kids.push(FileNode {
                    id: path.clone(), name: e.name.clone(), path,
                    node_type: if e.is_dir { "dir".into() } else { "file".into() },
                    size: if e.is_dir { 0 } else { e.size }, total: e.size,
                    file_count: if e.is_dir { 0 } else { 1 }, mtime: e.mtime, atime: e.atime,
                    category: cat, children: if e.is_dir { Some(Vec::new()) } else { None },
                });
            }
            kids.sort_by(|a, b| b.total.cmp(&a.total));
            if kids.len() > max_children {
                let rest = kids.split_off(max_children);
                kids.push(super::make_virtual_node(drive, rest));
            }
            top.sort_by(|a, b| b.size.cmp(&a.size));
            top.truncate(100);
            return (FileNode {
                id: drive.into(), name: drive.into(), path: drive.into(), node_type: "dir".into(),
                size: 0, total, file_count, mtime: 0, atime: 0, category: FileCategory::Other,
                children: Some(kids),
            }, top, collect_duplicates(&by_size), file_count, dir_count, true);
        }
    };

    let mut children_map: HashMap<u64, Vec<usize>> = HashMap::new();
    let known: HashSet<u64> = entries.iter().map(|e| e.file_ref).collect();
    let mut orphan_count = 0usize;
    for (i, e) in entries.iter().enumerate() {
        if i == root_idx || e.file_ref == e.parent_ref { continue }
        if !known.contains(&e.parent_ref) {
            // Parent record is missing from the MFT. Do not fabricate a drive-root path
            // for an orphan; skip it and report truncation honestly.
            orphan_count += 1;
            continue;
        }
        children_map.entry(e.parent_ref).or_default().push(i);
    }

    let mut visited = HashSet::new();
    let mut top = Vec::new();
    let mut by_size: HashMap<u64, Vec<(String, String)>> = HashMap::new();
    let mut truncated = false;
    let mut files_kept = 0usize;

    fn build(
        idx: usize, entries: &[MftEntry], children: &HashMap<u64, Vec<usize>>,
        parent_path: &str, drive_root: &str, depth: usize, max_depth: usize, max_children: usize,
        max_files: usize, visited: &mut HashSet<usize>, top: &mut Vec<TopFile>,
        by_size: &mut HashMap<u64, Vec<(String, String)>>, truncated: &mut bool,
        files_kept: &mut usize,
    ) -> Option<FileNode> {
        if !visited.insert(idx) { *truncated = true; return None }
        let e = &entries[idx];
        if !e.is_dir {
            if *files_kept >= max_files { *truncated = true; return None }
            *files_kept += 1;
        }
        let path = if parent_path.is_empty() {
            let base = drive_root.trim_end_matches('\\');
            // Root record is typically named "" or "."; avoid C:\\ or C:\.\ paths.
            if e.name.is_empty() || e.name == "." {
                format!("{}\\", base)
            } else {
                format!("{}\\{}", base, e.name)
            }
        } else {
            format!("{}\\{}", parent_path.trim_end_matches('\\'), e.name)
        };
        let ext = std::path::Path::new(&e.name).extension()
            .map(|x| x.to_string_lossy().into_owned()).unwrap_or_default();
        let cat = if e.is_dir { FileCategory::Other } else { FileCategory::from_ext(&ext) };

        let mut kids = Vec::new();
        let mut total = e.size;
        let mut file_count = if e.is_dir { 0u64 } else { 1 };
        if !e.is_dir && e.size >= 50 * 1024 * 1024 {
            top.push(TopFile { path: path.clone(), name: e.name.clone(), size: e.size, category: cat, mtime: e.mtime, atime: e.atime });
        }
        if !e.is_dir && e.size >= 1024 * 1024 {
            by_size.entry(e.size).or_default().push((e.name.clone(), path.clone()));
        }

        if let Some(idxs) = children.get(&e.file_ref) {
            if depth >= max_depth || depth >= MAX_TREE_DEPTH {
                *truncated = true;
                // Include descendant sizes, large files, and duplicate candidates without expanding nodes.
                let mut stack: Vec<(usize, String)> = idxs.iter().map(|&ci| (ci, path.clone())).collect();
                let mut seen = HashSet::new();
                seen.insert(idx);
                while let Some((ci, parent)) = stack.pop() {
                    if !seen.insert(ci) { continue }
                    let c = &entries[ci];
                    let cpath = format!("{}\\{}", parent.trim_end_matches('\\'), c.name);
                    total = total.saturating_add(c.size);
                    if !c.is_dir {
                        file_count += 1;
                        if c.size >= 50 * 1024 * 1024 {
                            let ext = std::path::Path::new(&c.name).extension()
                                .map(|x| x.to_string_lossy().into_owned()).unwrap_or_default();
                            top.push(TopFile {
                                path: cpath.clone(), name: c.name.clone(), size: c.size,
                                category: FileCategory::from_ext(&ext), mtime: c.mtime, atime: c.atime,
                            });
                        }
                        if c.size >= 1024 * 1024 {
                            by_size.entry(c.size).or_default().push((c.name.clone(), cpath.clone()));
                        }
                    }
                    if let Some(grand) = children.get(&c.file_ref) {
                        stack.extend(grand.iter().map(|&g| (g, cpath.clone())));
                    }
                }
            } else {
                for &ci in idxs {
                    if ci == idx { continue }
                    if let Some(child) = build(ci, entries, children, &path, drive_root, depth + 1,
                        max_depth, max_children, max_files, visited, top, by_size, truncated, files_kept)
                    {
                        total = total.saturating_add(child.total);
                        file_count = file_count.saturating_add(child.file_count);
                        kids.push(child);
                    }
                }
                if kids.len() > max_children {
                    kids.sort_by(|a, b| b.total.cmp(&a.total));
                    let rest: Vec<FileNode> = kids.split_off(max_children);
                    kids.push(super::make_virtual_node(&path, rest));
                    *truncated = true;
                } else {
                    kids.sort_by(|a, b| b.total.cmp(&a.total));
                }
            }
        }
        Some(FileNode {
            id: path.clone(), name: e.name.clone(), path,
            node_type: if e.is_dir { "dir".into() } else { "file".into() },
            size: if e.is_dir { 0 } else { e.size }, total, file_count, mtime: e.mtime, atime: e.atime,
            category: cat, children: if e.is_dir { Some(kids) } else { None },
        })
    }

    let root = build(root_idx, &entries, &children_map, "", drive, 0, max_depth, max_children,
        max_files, &mut visited, &mut top, &mut by_size, &mut truncated, &mut files_kept)
        .unwrap_or_else(|| FileNode {
            id: drive.into(), name: drive.into(), path: drive.into(), node_type: "dir".into(),
            size: 0, total: 0, file_count: 0, mtime: 0, atime: 0, category: FileCategory::Other,
            children: Some(Vec::new()),
        });
    top.sort_by(|a, b| b.size.cmp(&a.size));
    top.truncate(100);

    let dups = collect_duplicates(&by_size);

    let dir_count = entries.iter().filter(|e| e.is_dir).count() as u64;
    let file_count = root.file_count;
    (root, top, dups, file_count, dir_count, truncated || orphan_count > 0)
}

/// MFT direct read with optional progress reporting and cancellation.
pub fn scan_mft_control(
    drive: &str, max_files: usize, max_depth: usize, max_children: usize,
    control: Option<std::sync::Arc<super::ScanControl>>, emit: &dyn Fn(&str, u64, u64),
) -> Result<MftScanOutput, String> {
    let started = Instant::now();
    let entries = read_mft(drive, control.as_deref(), emit)?;
    if let Some(c) = &control { c.wait_if_paused() }
    if control.as_ref().map(|c| c.canceled()).unwrap_or(false) { return Err("MFT scan cancelled".into()) }
    emit("building-tree", 0, entries.len() as u64);
    // Enforce max_files while building the tree rather than truncating raw MFT records,
    // which would orphan children whose parent record was cut off.
    let (root, top_files, duplicate_groups, file_count, dir_count, tree_truncated) =
        build_tree(entries, drive, max_depth, max_children, max_files);
    if let Some(c) = &control { c.wait_if_paused() }
    if control.as_ref().map(|c| c.canceled()).unwrap_or(false) { return Err("MFT scan cancelled".into()) }
    let duration_ms = started.elapsed().as_millis() as u64;
    let label = format!("MFT direct read · {}ms", duration_ms);
    Ok(MftScanOutput {
        root, top_files, duplicate_groups, file_count, dir_count,
        duration_ms, truncated: tree_truncated, engine_label: label,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Depth-truncated descendants must still contribute to totals, top files, and duplicate groups.
    #[test]
    fn test_depth_truncation_keeps_stats_and_duplicates() {
        let e = |file_ref, parent_ref, name: &str, is_dir, size| MftEntry {
            file_ref, parent_ref, name: name.into(), is_dir, size, mtime: 0, atime: 0,
        };
        let big = 60 * 1024 * 1024;
        let entries = vec![
            e(5, 5, "", true, 0),
            e(100, 5, "Deep", true, 0),
            e(101, 100, "big.bin", false, big),
            e(102, 100, "big.bin", false, big),
        ];
        let (root, top, dups, file_count, _, truncated) =
            build_tree(entries, "C:", 1, 150, 1000);
        assert!(truncated);
        assert_eq!(root.total, big * 2);
        assert_eq!(file_count, 2);
        assert_eq!(top.len(), 2);
        assert!(top.iter().all(|f| f.path == r"C:\Deep\big.bin"));
        assert_eq!(dups.len(), 1);
        assert_eq!(dups[0].files.len(), 2);
    }

    /// Non-resident $DATA must report the real data size (+0x30), not allocated size (+0x28).
    #[test]
    fn test_parse_file_record_uses_real_data_size() {
        let mut rec = vec![0u8; 1024];
        rec[0..4].copy_from_slice(b"FILE");
        rec[20..22].copy_from_slice(&48u16.to_le_bytes());
        rec[22..24].copy_from_slice(&1u16.to_le_bytes()); // in use, file
        // $FILE_NAME resident attribute at 48.
        rec[48..52].copy_from_slice(&0x30u32.to_le_bytes());
        rec[52..56].copy_from_slice(&104u32.to_le_bytes());
        rec[68..70].copy_from_slice(&0x18u16.to_le_bytes()); // content at +24
        let c = 48 + 24;
        rec[c..c + 8].copy_from_slice(&5u64.to_le_bytes()); // parent ref = root
        rec[c + 64] = 1; // Win32 namespace
        rec[c + 65] = 5; // "a.txt"
        for (i, ch) in "a.txt".encode_utf16().enumerate() {
            rec[c + 66 + i * 2..c + 68 + i * 2].copy_from_slice(&ch.to_le_bytes());
        }
        // $STANDARD_INFORMATION resident attribute at 48 + 104 = 152 (length 96).
        let s = 48 + 104;
        rec[s..s + 4].copy_from_slice(&0x10u32.to_le_bytes());
        rec[s + 4..s + 8].copy_from_slice(&96u32.to_le_bytes());
        rec[s + 20..s + 22].copy_from_slice(&0x18u16.to_le_bytes()); // content at +24
        let sc = s + 24;
        const EPOCH: i64 = 116444736000000000;
        rec[sc + 0x08..sc + 0x10].copy_from_slice(&(EPOCH + 1_700_000_000_000i64 * 10_000).to_le_bytes());
        rec[sc + 0x18..sc + 0x20].copy_from_slice(&(EPOCH + 1_600_000_000_000i64 * 10_000).to_le_bytes());
        // $DATA non-resident attribute at 152 + 96 = 248.
        let d = s + 96;
        rec[d..d + 4].copy_from_slice(&0x80u32.to_le_bytes());
        rec[d + 4..d + 8].copy_from_slice(&128u32.to_le_bytes());
        rec[d + 8] = 1; // non-resident
        rec[d + 0x20..d + 0x22].copy_from_slice(&0x40u16.to_le_bytes()); // runlist offset
        rec[d + 0x28..d + 0x30].copy_from_slice(&4096u64.to_le_bytes()); // allocated size
        rec[d + 0x30..d + 0x38].copy_from_slice(&123u64.to_le_bytes()); // real data size
        let e = parse_file_record(&rec, 42).unwrap();
        assert_eq!(e.name, "a.txt");
        assert_eq!(e.parent_ref, 5);
        assert_eq!(e.size, 123);
        assert_eq!(e.mtime, 1_700_000_000_000);
        assert_eq!(e.atime, 1_600_000_000_000);
        assert!(!e.is_dir);
    }

    /// Parallel chunk parsing must produce the exact same ordered entries as serial parsing.
    #[test]
    fn test_parse_records_parallel_matches_serial() {
        let record_size = 1024usize;
        let count = 600usize;
        let mut buf = vec![0u8; record_size * count];
        for i in 0..count {
            if i % 3 != 0 { continue }
            let r = &mut buf[i * record_size..(i + 1) * record_size];
            r[0..4].copy_from_slice(b"FILE");
            r[4..6].copy_from_slice(&48u16.to_le_bytes()); // USA offset
            r[6..8].copy_from_slice(&2u16.to_le_bytes());  // USA count (2 sectors)
            r[20..22].copy_from_slice(&56u16.to_le_bytes()); // first attribute
            r[22..24].copy_from_slice(&1u16.to_le_bytes()); // in use, file
            r[48..50].copy_from_slice(&0x1234u16.to_le_bytes()); // USA sequence
            r[50..52].copy_from_slice(&0x0001u16.to_le_bytes());
            r[52..54].copy_from_slice(&0x0002u16.to_le_bytes());
            r[510..512].copy_from_slice(&0x1234u16.to_le_bytes());
            r[1022..1024].copy_from_slice(&0x1234u16.to_le_bytes());
            // $FILE_NAME at 56
            r[56..60].copy_from_slice(&0x30u32.to_le_bytes());
            r[60..64].copy_from_slice(&104u32.to_le_bytes());
            r[76..78].copy_from_slice(&0x18u16.to_le_bytes());
            let c = 56 + 24;
            r[c..c + 8].copy_from_slice(&5u64.to_le_bytes());
            r[c + 64] = 1;
            r[c + 65] = 5;
            for (k, ch) in "a.txt".encode_utf16().enumerate() {
                r[c + 66 + k * 2..c + 68 + k * 2].copy_from_slice(&ch.to_le_bytes());
            }
            // $DATA resident at 160
            let d = 160;
            r[d..d + 4].copy_from_slice(&0x80u32.to_le_bytes());
            r[d + 4..d + 8].copy_from_slice(&48u32.to_le_bytes());
            r[d + 0x10..d + 0x14].copy_from_slice(&16u32.to_le_bytes());
        }
        let serial: Vec<MftEntry> = (0..count).filter_map(|i| {
            let s = i * record_size;
            let fixed = fixup_record(&buf[s..s + record_size]);
            if fixed.is_empty() { None } else { parse_file_record(&fixed, 1000 + i as u64) }
        }).collect();
        let parallel = parse_records_parallel(&buf, record_size, 1000, count);
        assert_eq!(serial.len(), 200);
        assert_eq!(parallel.len(), serial.len());
        for (a, b) in serial.iter().zip(parallel.iter()) {
            assert_eq!(a.file_ref, b.file_ref);
            assert_eq!(a.name, b.name);
            assert_eq!(a.size, b.size);
        }
    }

    /// A hard-linked file (same file_ref under two parent directories) must count once.
    #[test]
    fn test_hardlink_file_ref_counted_once() {
        let e = |file_ref, parent_ref, name: &str, is_dir, size| MftEntry {
            file_ref, parent_ref, name: name.into(), is_dir, size, mtime: 0, atime: 0,
        };
        let entries = vec![
            e(5, 5, "", true, 0),
            e(100, 5, "A", true, 0),
            e(101, 5, "B", true, 0),
            e(777, 100, "link.bin", false, 80 * 1024 * 1024),
            e(777, 101, "link.bin", false, 80 * 1024 * 1024),
        ];
        let (root, _, _, file_count, _, _) = build_tree(entries, "C:", 7, 150, 1000);
        assert_eq!(file_count, 1);
        assert_eq!(root.total, 80 * 1024 * 1024);
    }

    /// Fragmented $MFT runlist: positive then negative LCN delta (signed offset).
    #[test]
    fn test_parse_mft_runs() {
        let mut rec = vec![0u8; 1024];
        rec[0..4].copy_from_slice(b"FILE");
        rec[20..22].copy_from_slice(&56u16.to_le_bytes());
        rec[22..24].copy_from_slice(&1u16.to_le_bytes());
        // Non-resident $DATA attribute at offset 56, length 128.
        rec[56..60].copy_from_slice(&0x80u32.to_le_bytes());
        rec[60..64].copy_from_slice(&128u32.to_le_bytes());
        rec[64] = 1; // non-resident
        rec[56 + 0x20..56 + 0x22].copy_from_slice(&0x40u16.to_le_bytes()); // runlist at +0x40
        let r = 56 + 0x40;
        rec[r] = 0x11; rec[r + 1] = 0x02; rec[r + 2] = 0x0A; // 2 clusters @ LCN +10
        rec[r + 3] = 0x11; rec[r + 4] = 0x02; rec[r + 5] = 0xFC; // 2 clusters @ LCN -4
        rec[r + 6] = 0x00;
        let runs = parse_mft_runs(&rec, 4096).unwrap();
        assert_eq!(runs, vec![
            MftRun { logical_offset: 0, physical_offset: 10 * 4096, length: 2 * 4096 },
            MftRun { logical_offset: 2 * 4096, physical_offset: 6 * 4096, length: 2 * 4096 },
        ]);
        assert_eq!(parse_mft_runs(&rec, 0), None);
    }

    /// The NTFS root record is named "" or "."; generated paths must stay canonical (C:\Dir\File).
    #[test]
    fn test_root_path_has_no_double_separator() {
        for root_name in ["", "."] {
            let e = |file_ref, parent_ref, name: &str, is_dir, size| MftEntry {
                file_ref, parent_ref, name: name.into(), is_dir, size, mtime: 0, atime: 0,
            };
            let entries = vec![
                e(5, 5, root_name, true, 0),
                e(100, 5, "Work", true, 0),
                e(101, 100, "a.txt", false, 123),
            ];
            let (root, _, _, _, _, _) = build_tree(entries, "C:", 7, 150, 1000);
            assert_eq!(root.path, r"C:\");
            assert_eq!(root.children.as_ref().unwrap()[0].path, r"C:\Work");
            assert_eq!(root.children.as_ref().unwrap()[0].children.as_ref().unwrap()[0].path, r"C:\Work\a.txt");
        }
    }
}
