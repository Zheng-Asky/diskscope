// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

//! NTFS MFT 直读引擎（WizTree 同类方案）
//! 原理：以管理员权限打开卷 \\.\X:，通过 FSCTL_GET_NTFS_VOLUME_DATA 拿到
//! $MFT 的起始簇、每记录字节数、有效长度；批量顺序读取整个 MFT 数据区，
//! 逐条解析 FILE 记录的 $STANDARD_INFORMATION / $FILE_NAME / $DATA 属性，
//! 重建目录树。相比逐目录遍历，省去目录递归与海量 syscall，速度接近 WizTree。
//!
//! 权限不足（非管理员）时返回 Err，由 engine::scan 自动降级到递归遍历。
use crate::models::{FileCategory, FileNode, TopFile};
use std::collections::HashMap;
use std::time::Instant;
use windows::Win32::Foundation::GENERIC_READ;
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ, FILE_SHARE_WRITE,
    OPEN_EXISTING, SetFilePointerEx, ReadFile,
};
use windows::Win32::System::IO::DeviceIoControl;
use windows::core::PCWSTR;

const FSCTL_GET_NTFS_VOLUME_DATA: u32 = 0x000900c8;

// NTFS_VOLUME_DATA_BUFFER (MS-FSCC 2.1.2)，前 96 字节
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
}

/// 修复 MFT 记录的 USA（Update Sequence Array），返回可安全解析的副本
fn fixup_record(record: &[u8]) -> Vec<u8> {
    if record.len() < 48 || &record[0..4] != b"FILE" { return Vec::new() }
    let usa_offset = u16::from_le_bytes([record[4], record[5]]) as usize;
    let usa_count = u16::from_le_bytes([record[6], record[7]]) as usize;
    if usa_offset >= record.len() || usa_count == 0 || usa_count > 64 { return Vec::new() }

    let mut buf = record.to_vec();
    let sector_size = 512usize;
    // USA[0] 是序列号，之后每 2 字节是对应扇区末尾 2 字节的原始数据
    for i in 0..(usa_count - 1) {
        let end = (i + 1) * sector_size - 2;
        if end + 2 > buf.len() { break }
        let fixup_pos = usa_offset + 2 + i * 2;
        if fixup_pos + 2 > buf.len() { break }
        buf[end] = buf[fixup_pos];
        buf[end + 1] = buf[fixup_pos + 1];
    }
    buf
}

/// 解析一条 MFT FILE 记录，提取文件名、父引用、大小、时间、是否目录
fn parse_file_record(buf: &[u8], record_num: u64) -> Option<MftEntry> {
    if buf.len() < 48 || &buf[0..4] != b"FILE" { return None }
    let flags = u16::from_le_bytes([buf[22], buf[23]]);
    let in_use = (flags & 0x0001) != 0;
    let is_dir = (flags & 0x0002) != 0;
    if !in_use { return None }

    let first_attr = u16::from_le_bytes([buf[20], buf[21]]) as usize;
    let mut offset = first_attr;
    let mut name: Option<String> = None;
    let mut parent_ref = 0u64;
    let mut mtime = 0u64;
    let mut data_size = 0u64;

    while offset + 16 <= buf.len() {
        let attr_type = u32::from_le_bytes(buf[offset..offset+4].try_into().ok()?);
        if attr_type == 0xFFFFFFFF { break }
        let attr_len = u32::from_le_bytes(buf[offset+4..offset+8].try_into().ok()?) as usize;
        if attr_len < 16 || offset + attr_len > buf.len() { break }
        let non_resident = buf[offset + 8] != 0;
        let name_len = buf[offset + 9] as usize;

        // 只处理未命名属性
        if name_len == 0 {
            match attr_type {
                0x10 => { // $STANDARD_INFORMATION
                    if !non_resident {
                        let c = offset + u16::from_le_bytes([buf[offset+20], buf[offset+21]]) as usize;
                        if c + 32 <= buf.len() {
                            // 修改时间在 +0x18
                            let ft = i64::from_le_bytes(buf[c+0x18..c+0x20].try_into().ok()?);
                            mtime = filetime_to_unix_ms(ft);
                        }
                    }
                }
                0x30 => { // $FILE_NAME
                    if !non_resident {
                        let c = offset + u16::from_le_bytes([buf[offset+20], buf[offset+21]]) as usize;
                        if c + 66 <= buf.len() {
                            let parent = u64::from_le_bytes(buf[c..c+8].try_into().ok()?);
                            let ns = buf[c + 64]; // name space
                            let nlen = buf[c + 65] as usize;
                            let nstart = c + 66;
                            if nstart + nlen * 2 <= buf.len() {
                                let w: Vec<u16> = buf[nstart..nstart+nlen*2]
                                    .chunks_exact(2)
                                    .map(|x| u16::from_le_bytes([x[0], x[1]]))
                                    .collect();
                                let nm = String::from_utf16_lossy(&w);
                                // 优先 Win32 (ns=1) 或 Win32&DOS (ns=3)，避免 DOS 8.3 短名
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
                        // 数据大小（Real Size）在 +0x28
                        if offset + 0x30 <= buf.len() {
                            data_size = u64::from_le_bytes(buf[offset+0x28..offset+0x30].try_into().ok()?);
                        }
                    } else {
                        let content_len = u32::from_le_bytes(buf[offset+0x10..offset+0x14].try_into().ok()?);
                        data_size = content_len as u64;
                    }
                }
                _ => {}
            }
        }
        offset += attr_len;
    }

    let name = name?;
    // 过滤系统元数据文件与无意义记录
    if name.starts_with('$') && name != "$MFT" { return None }
    Some(MftEntry {
        file_ref: record_num,
        parent_ref: parent_ref & 0x0000_FFFF_FFFF_FFFF,
        name,
        is_dir,
        size: if is_dir { 0 } else { data_size },
        mtime,
    })
}

/// MFT 直读：批量读取 $MFT 数据区
fn read_mft(volume: &str) -> Result<Vec<MftEntry>, String> {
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
    }.map_err(|e| format!("打开卷 {} 失败（需管理员权限）: {}", path, e))?;
    if handle.is_invalid() { return Err("卷句柄无效".into()) }

    // 获取卷布局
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
        return Err("FSCTL_GET_NTFS_VOLUME_DATA 失败".into());
    }
    if vd.bytes_per_mft_record == 0 || vd.mft_valid_data_length == 0 {
        unsafe { let _ = windows::Win32::Foundation::CloseHandle(handle); }
        return Err("卷布局无效".into());
    }

    let record_size = vd.bytes_per_mft_record as u64;
    let mft_offset = vd.mft_start_lcn * vd.bytes_per_cluster as u64;
    let total_records = vd.mft_valid_data_length / record_size;

    // 批量读取：每次 4MB，覆盖多条记录
    let chunk_records = (4 * 1024 * 1024) / record_size as usize;
    let mut buf = vec![0u8; chunk_records * record_size as usize];
    let mut entries = Vec::new();
    let mut record_num = 0u64;

    while record_num < total_records {
        let this_chunk = ((total_records - record_num) as usize).min(chunk_records);
        let bytes = this_chunk * record_size as usize;

        // 定位到 MFT 当前块
        let pos = (mft_offset + record_num * record_size) as i64;
        unsafe {
            if SetFilePointerEx(handle, pos, None, windows::Win32::Storage::FileSystem::FILE_BEGIN).is_err() { break }
            let mut read_bytes = 0u32;
            if ReadFile(handle, Some(&mut buf[..bytes]), Some(&mut read_bytes), None).is_err() { break }
        }

        for i in 0..this_chunk {
            let start = i * record_size as usize;
            let end = start + record_size as usize;
            if end > buf.len() { break }
            let fixed = fixup_record(&buf[start..end]);
            if fixed.is_empty() { continue }
            if let Some(e) = parse_file_record(&fixed, record_num + i as u64) {
                entries.push(e);
            }
        }
        record_num += this_chunk as u64;
    }

    unsafe { let _ = windows::Win32::Foundation::CloseHandle(handle); }
    if entries.is_empty() { Err("MFT 解析无结果".into()) } else { Ok(entries) }
}

/// 由 MFT 记录重建目录树
fn build_tree(entries: Vec<MftEntry>, drive: &str) -> (FileNode, Vec<TopFile>, u64) {
    let mut children_map: HashMap<u64, Vec<usize>> = HashMap::new();
    for (i, e) in entries.iter().enumerate() {
        if e.file_ref == e.parent_ref { continue }
        children_map.entry(e.parent_ref).or_default().push(i);
    }

    fn build(
        idx: usize, entries: &[MftEntry], children: &HashMap<u64, Vec<usize>>,
        parent_path: &str, drive_root: &str, top: &mut Vec<TopFile>,
    ) -> FileNode {
        let e = &entries[idx];
        let path = if parent_path.is_empty() {
            format!("{}\\{}", drive_root.trim_end_matches('\\'), e.name)
        } else {
            format!("{}\\{}", parent_path, e.name)
        };
        let ext = std::path::Path::new(&e.name).extension()
            .map(|x| x.to_string_lossy().into_owned()).unwrap_or_default();
        let cat = if e.is_dir { FileCategory::Other } else { FileCategory::from_ext(&ext) };

        let mut kids = Vec::new();
        let mut total = e.size;
        let mut file_count = if e.is_dir { 0 } else { 1 };
        if let Some(idxs) = children.get(&e.file_ref) {
            for &ci in idxs {
                if ci == idx { continue }
                let child = build(ci, entries, children, &path, drive_root, top);
                total += child.total;
                file_count += child.file_count;
                kids.push(child);
            }
            kids.sort_by(|a, b| b.total.cmp(&a.total));
        }
        if !e.is_dir && e.size >= 50 * 1024 * 1024 {
            top.push(TopFile { path: path.clone(), name: e.name.clone(), size: e.size, category: cat, mtime: e.mtime });
        }
        FileNode {
            id: path.clone(), name: e.name.clone(), path,
            node_type: if e.is_dir { "dir".into() } else { "file".into() },
            size: if e.is_dir { 0 } else { e.size }, total, file_count, mtime: e.mtime,
            category: cat, children: if e.is_dir { Some(kids) } else { None },
        }
    }

    let root_idx = entries.iter().position(|e| e.file_ref == e.parent_ref).unwrap_or(0);
    let mut top = Vec::new();
    let root = build(root_idx, &entries, &children_map, "", drive, &mut top);
    top.sort_by(|a, b| b.size.cmp(&a.size));
    let dir_count = entries.iter().filter(|e| e.is_dir).count() as u64;
    (root, top, dir_count)
}

/// MFT 直读入口：返回 (root, top, file_count, dir_count, engine_label)
pub fn scan_mft(drive: &str, max_files: usize) -> Result<(FileNode, Vec<TopFile>, u64, u64, String), String> {
    let started = Instant::now();
    let mut entries = read_mft(drive)?;
    if entries.len() > max_files { entries.truncate(max_files) }
    let (root, top, dir_count) = build_tree(entries, drive);
    let file_count = root.file_count;
    let duration_ms = started.elapsed().as_millis() as u64;
    let label = format!("MFT 直读 · {}ms", duration_ms);
    Ok((root, top, file_count, dir_count, label))
}
