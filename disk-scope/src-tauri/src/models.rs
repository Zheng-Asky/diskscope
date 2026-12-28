// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FileCategory {
    Video,
    Image,
    Document,
    Archive,
    Code,
    System,
    Audio,
    Other,
}

impl FileCategory {
    pub fn from_ext(ext: &str) -> Self {
        let e = ext.trim_start_matches('.').to_lowercase();
        let in_set = |arr: &[&str]| arr.contains(&e.as_str());
        if in_set(&["mp4","mkv","avi","mov","wmv","flv","webm","m4v","ts"]) { return Self::Video }
        if in_set(&["jpg","jpeg","png","gif","bmp","webp","svg","tif","tiff","heic","raw"]) { return Self::Image }
        if in_set(&["mp3","wav","flac","aac","ogg","m4a","wma"]) { return Self::Audio }
        if in_set(&["pdf","doc","docx","xls","xlsx","ppt","pptx","txt","md","rtf","csv","epub","odt"]) { return Self::Document }
        if in_set(&["zip","rar","7z","tar","gz","bz2","xz","iso","dmg","cab"]) { return Self::Archive }
        if in_set(&["exe","dll","sys","msi","bin","dat","tmp","log","ini","cfg","reg","db","sqlite"]) { return Self::System }
        if in_set(&["js","jsx","ts","tsx","py","java","c","cpp","h","hpp","cs","go","rs","php","rb","sh","bat","ps1","json","yaml","yml","toml","xml","html","css","scss","vue","svelte","sql","gradle","mk"]) { return Self::Code }
        Self::Other
    }

    #[allow(dead_code)]
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Video => "video", Self::Image => "image", Self::Document => "document",
            Self::Archive => "archive", Self::Code => "code", Self::System => "system",
            Self::Audio => "audio", Self::Other => "other",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileNode {
    pub id: String,
    pub name: String,
    pub path: String,
    #[serde(rename = "type")]
    pub node_type: String,
    pub size: u64,
    pub total: u64,
    pub file_count: u64,
    pub mtime: u64,
    pub category: FileCategory,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<FileNode>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveInfo {
    pub name: String,
    pub label: String,
    pub total: u64,
    pub free: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanMeta {
    pub drive: String,
    pub scanned_at: u64,
    pub duration_ms: u64,
    pub file_count: u64,
    pub dir_count: u64,
    pub total_bytes: u64,
    pub truncated: bool,
    pub skipped: Vec<String>,
    pub engine: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TypeStat {
    pub category: FileCategory,
    pub bytes: u64,
    pub count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopFile {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub category: FileCategory,
    pub mtime: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub hash: String,
    pub size: u64,
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub meta: ScanMeta,
    pub root: FileNode,
    pub type_stats: Vec<TypeStat>,
    pub top_files: Vec<TopFile>,
    pub duplicate_groups: Vec<DuplicateGroup>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub id: String,
    pub name: String,
    pub created_at: u64,
    pub drive: Option<String>,
    pub result: ScanResult,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffEntry {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub delta: i64,
    pub before: u64,
    pub after: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupItemResult {
    pub path: String,
    pub ok: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupResult {
    pub ok: bool,
    pub succeeded: usize,
    pub failed: usize,
    pub freed_bytes: u64,
    pub items: Vec<CleanupItemResult>,
    pub to_recycle_bin: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleConfig {
    pub enabled: bool,
    pub drive: String,
    pub interval: String,   // "daily" | "weekly" | "monthly" | "hours:N"
    pub hour: u32,          // 0-23
    pub minute: u32,        // 0-59
    #[serde(default)]
    pub weekday: Option<u32>,      // 0 = Sunday .. 6 = Saturday (weekly)
    #[serde(default)]
    pub day_of_month: Option<u32>, // 1-31 (monthly)
}
