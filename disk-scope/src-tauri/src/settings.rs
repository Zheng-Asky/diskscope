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
    /// Registered UNC network share roots (\\server\share), read-only scan sources.
    #[serde(default)]
    pub unc_roots: Vec<String>,
    /// Registered local cloud-sync folders (e.g. C:\Users\me\OneDrive), read-only scan sources.
    #[serde(default)]
    pub cloud_roots: Vec<String>,
    /// Double-click action for files: "open" | "explore" | "drill".
    #[serde(default = "default_double_click_action")]
    pub double_click_action: String,
}

fn default_retention() -> usize { 50 }
fn default_true() -> bool { true }
fn default_theme() -> String { "dark".into() }
fn default_aging_days() -> u32 { 180 }
fn default_double_click_action() -> String { "open".into() }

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
            unc_roots: Vec::new(),
            cloud_roots: Vec::new(),
            double_click_action: default_double_click_action(),
        }
    }
}

/// Normalize a UNC root to `\\server\share` (rejecting `..`, subpaths, and invalid characters).
pub fn normalize_unc_root(s: &str) -> Result<String, String> {
    let t = s.trim().replace('/', "\\").trim_end_matches('\\').to_string();
    if !t.starts_with(r"\\") { return Err("UNC path must start with \\\\".into()) }
    let rest = &t[2..];
    let parts: Vec<&str> = rest.split('\\').collect();
    if parts.len() != 2 || parts.iter().any(|p| p.is_empty() || *p == "." || *p == "..") {
        return Err("UNC root must be exactly \\\\server\\share".into());
    }
    let invalid = |p: &str| p.chars().any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'));
    if parts.iter().any(|p| invalid(p)) { return Err("UNC root contains invalid characters".into()) }
    Ok(t)
}

/// Normalize a cloud-sync folder to a local absolute path without trailing separator.
pub fn normalize_cloud_root(s: &str) -> Result<String, String> {
    let t = s.trim().replace('/', "\\").trim_end_matches('\\').to_string();
    let b = t.as_bytes();
    if b.len() <= 3 || !b[0].is_ascii_alphabetic() || b[1] != b':' || b[2] != b'\\' {
        return Err("Cloud folder must be a local absolute path (e.g. C:\\Users\\me\\OneDrive)".into());
    }
    let parts: Vec<&str> = t[3..].split('\\').collect();
    if parts.iter().any(|p| p.is_empty() || *p == "." || *p == "..") {
        return Err("Cloud folder contains invalid path segments".into());
    }
    let invalid = |p: &str| p.chars().any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'));
    if parts.iter().any(|p| invalid(p)) { return Err("Cloud folder contains invalid characters".into()) }
    Ok(t)
}

/// Best-effort provider name inferred from the sync folder name.
pub fn cloud_provider(path: &str) -> &'static str {
    let name = path.rsplit('\\').next().unwrap_or("").to_lowercase();
    if name.contains("onedrive") { "OneDrive" }
    else if name.contains("dropbox") { "Dropbox" }
    else if name.contains("google") && name.contains("drive") { "Google Drive" }
    else if name.contains("icloud") { "iCloud" }
    else if name.contains("jianguoyun") || name.contains("nutstore") { "Nutstore" }
    else if name.contains("nextcloud") { "Nextcloud" }
    else if name.contains("box") { "Box" }
    else { "Cloud Folder" }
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

/// Normalize the double-click action to one of the supported values.
pub fn normalize_double_click_action(s: &str) -> String {
    match s.trim().to_ascii_lowercase().as_str() {
        "explore" => "explore".into(),
        "drill" => "drill".into(),
        _ => "open".into(),
    }
}

pub fn save(settings: &AppSettings) -> Result<(), String> {
    let path = settings_file();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Cannot create settings directory: {}", e))?;
    }
    let mut clean = settings.clone();
    clean.double_click_action = normalize_double_click_action(&clean.double_click_action);
    let s = serde_json::to_string_pretty(&clean).map_err(|e| format!("Cannot serialize settings: {}", e))?;
    fs::write(path, s).map_err(|e| format!("Cannot save settings: {}", e))?;
    apply(&clean);
    Ok(())
}

/// Apply loaded settings to runtime policy and audit modules.
pub fn apply(settings: &AppSettings) {
    crate::policy::set_user_excluded(&settings.exclude);
    crate::policy::set_cloud_roots(&settings.cloud_roots);
    crate::audit::set_enabled(settings.audit_log_enabled);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_network_and_cloud_root_normalization() {
        assert_eq!(normalize_unc_root(r"\\server\share\").unwrap(), r"\\server\share");
        assert_eq!(normalize_unc_root("//nas/media/").unwrap(), r"\\nas\media");
        assert!(normalize_unc_root(r"\\server\share\sub").is_err());
        assert!(normalize_unc_root(r"\\server\..\share").is_err());
        assert!(normalize_unc_root(r"C:\data").is_err());
        assert_eq!(normalize_cloud_root(r"C:\Users\Alice\OneDrive\").unwrap(), r"C:\Users\Alice\OneDrive");
        assert!(normalize_cloud_root(r"C:\").is_err());
        assert!(normalize_cloud_root(r"C:\Users\..\OneDrive").is_err());
        assert!(normalize_cloud_root(r"\\server\share\OneDrive").is_err());
        assert_eq!(cloud_provider(r"C:\Users\Alice\OneDrive"), "OneDrive");
    }

    #[test]
    fn test_double_click_action_normalization() {
        assert_eq!(normalize_double_click_action("open"), "open");
        assert_eq!(normalize_double_click_action("EXPLORE"), "explore");
        assert_eq!(normalize_double_click_action(" drill "), "drill");
        assert_eq!(normalize_double_click_action("unknown"), "open");
    }
}
