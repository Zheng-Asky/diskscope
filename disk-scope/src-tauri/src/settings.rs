// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

//! User-configurable application settings persisted under %APPDATA%\DiskScope\settings.json.
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    /// Additional directory/file names to exclude from scans (merged with shared/policy.json).
    #[serde(default)]
    pub exclude: Vec<String>,
    /// Maximum number of snapshots to keep (0 = unlimited).
    #[serde(default = "default_retention")]
    pub snapshot_retention: usize,
    /// Whether successful cleanup batches are appended to the audit log.
    #[serde(default = "default_true")]
    pub audit_log_enabled: bool,
    /// UI theme: "dark" | "light" | "system".
    #[serde(default = "default_theme")]
    pub theme: String,
    /// Files older than this many days (by last access) are reported as aging in Insights.
    #[serde(default = "default_aging_days")]
    pub aging_days: u32,
    /// Files smaller than this many bytes are aggregated into a virtual node per folder (0 = disabled).
    #[serde(default)]
    pub min_node_size: u64,
    /// Additional file extensions flagged as temporary files (without leading dot).
    #[serde(default)]
    pub temp_extensions: Vec<String>,
}

fn default_retention() -> usize { 50 }
fn default_true() -> bool { true }
fn default_theme() -> String { "dark".into() }
fn default_aging_days() -> u32 { 180 }

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            exclude: Vec::new(),
            snapshot_retention: default_retention(),
            audit_log_enabled: true,
            theme: default_theme(),
            aging_days: default_aging_days(),
            min_node_size: 0,
            temp_extensions: Vec::new(),
        }
    }
}

fn settings_file() -> PathBuf {
    std::env::var("APPDATA")
        .map(|p| PathBuf::from(p).join("DiskScope").join("settings.json"))
        .unwrap_or_else(|_| std::env::temp_dir().join("diskscope-settings.json"))
}

pub fn load() -> AppSettings {
    fs::read_to_string(settings_file()).ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save(settings: &AppSettings) -> Result<(), String> {
    let path = settings_file();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Cannot create settings directory: {}", e))?;
    }
    let s = serde_json::to_string_pretty(settings).map_err(|e| format!("Cannot serialize settings: {}", e))?;
    fs::write(path, s).map_err(|e| format!("Cannot save settings: {}", e))?;
    apply(settings);
    Ok(())
}

/// Apply loaded settings to runtime policy and audit modules.
pub fn apply(settings: &AppSettings) {
    crate::policy::set_user_excluded(&settings.exclude);
    crate::audit::set_enabled(settings.audit_log_enabled);
}
