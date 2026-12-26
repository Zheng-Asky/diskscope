// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

//! 内容哈希精确去重：对候选文件流式计算 SHA-256，按内容分组
//! 流式分块读取（1MB），大文件不会占满内存
use crate::models::DuplicateGroup;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, BufReader};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HashResult {
    pub groups: Vec<DuplicateGroup>,
    pub hashed: usize,
    pub failed: usize,
}

/// 流式 SHA-256
fn file_sha256(path: &str) -> Result<String, String> {
    let file = File::open(path).map_err(|e| format!("打开失败: {}", e))?;
    let mut reader = BufReader::with_capacity(1024 * 1024, file);
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 1024 * 1024];
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("读取失败: {}", e))?;
        if n == 0 { break }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

/// 对候选路径做内容哈希，返回真重复组
/// candidates: 同大小同文件名的候选组（每组含多个路径）
pub fn hash_duplicates(candidates: Vec<DuplicateGroup>) -> HashResult {
    let mut by_hash: HashMap<String, (u64, Vec<String>)> = HashMap::new();
    let mut hashed = 0usize;
    let mut failed = 0usize;

    for group in candidates {
        let mut path_hashes: Vec<(String, String)> = Vec::new();
        for path in &group.files {
            match file_sha256(path) {
                Ok(h) => { hashed += 1; path_hashes.push((h, path.clone())) }
                Err(_) => { failed += 1 }
            }
        }
        // 按内容哈希再分组（同名同大小组内可能内容不同）
        let mut inner: HashMap<String, Vec<String>> = HashMap::new();
        for (h, p) in path_hashes { inner.entry(h).or_default().push(p) }
        for (h, files) in inner {
            if files.len() >= 2 {
                by_hash.entry(h).or_insert((group.size, Vec::new())).1.extend(files);
            }
        }
    }

    let mut groups: Vec<DuplicateGroup> = by_hash.into_iter()
        .map(|(hash, (size, files))| DuplicateGroup { hash, size, files })
        .collect();
    groups.sort_by(|a, b| (b.size * (b.files.len() as u64 - 1)).cmp(&(a.size * (a.files.len() as u64 - 1))));

    HashResult { groups, hashed, failed }
}
