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
        match crate::policy::category_for_ext(ext) {
            Some("video") => Self::Video,
            Some("image") => Self::Image,
            Some("audio") => Self::Audio,
            Some("document") => Self::Document,
            Some("archive") => Self::Archive,
            Some("system") => Self::System,
            Some("code") => Self::Code,
            _ => Self::Other,
        }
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
    /// Last access time (Unix ms). Absent in snapshots created before Phase 2.
    #[serde(default)]
    pub atime: u64,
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
    /// "local" | "unc" | "cloud" (absent in older clients)
    #[serde(default)]
    pub kind: String,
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
pub struct DiskHealth {
    pub drive: String,
    pub vendor: String,
    pub model: String,
    pub firmware: String,
    pub bus: String,
    pub removable: bool,
    pub smart_supported: bool,
    pub smart_failing: bool,
    /// Composite temperature in Celsius when reported by the device.
    #[serde(default)]
    pub temperature_c: Option<i32>,
    /// "ok" | "warning" | "unknown" | "unsupported"
    pub status: String,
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
    #[serde(default)]
    pub atime: u64,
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
