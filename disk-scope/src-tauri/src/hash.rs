// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

//! Exact content-hash dedupe: stream SHA-256 for candidate files and group by content
//! Streaming 1MB chunks so large files never exhaust memory
use crate::models::DuplicateGroup;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HashResult {
    pub groups: Vec<DuplicateGroup>,
    pub hashed: usize,
    pub failed: usize,
}

/// Streaming SHA-256 using a caller-owned 1 MiB buffer (avoids 1 MiB stack frames
/// and repeated zero-initialization of a megabyte for every candidate file).
fn file_sha256(path: &str, buf: &mut [u8]) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("Open failed: {}", e))?;
    let mut hasher = Sha256::new();
    loop {
        let n = file.read(buf).map_err(|e| format!("Read failed: {}", e))?;
        if n == 0 { break }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

/// Hash candidate paths and return true duplicate groups
/// candidates: groups of paths sharing the same size and filename
pub fn hash_duplicates(candidates: Vec<DuplicateGroup>) -> HashResult {
    let mut by_hash: HashMap<String, (u64, Vec<String>)> = HashMap::new();
    let mut hashed = 0usize;
    let mut failed = 0usize;
    let mut buf = vec![0u8; 1024 * 1024];

    for group in candidates {
        let mut path_hashes: Vec<(String, String)> = Vec::new();
        for path in &group.files {
            match file_sha256(path, &mut buf) {
                Ok(h) => { hashed += 1; path_hashes.push((h, path.clone())) }
                Err(_) => { failed += 1 }
            }
        }
        // Group by content hash (same name and size does not guarantee identical content)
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
    groups.sort_by(|a, b| b.size.saturating_mul(b.files.len() as u64 - 1)
        .cmp(&a.size.saturating_mul(a.files.len() as u64 - 1)));

    HashResult { groups, hashed, failed }
}
