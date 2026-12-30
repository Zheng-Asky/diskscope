// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

//! Enumerate installed Windows applications from the Uninstall registry keys.
//! Uninstallation is handed off to Windows' own Apps & features settings page;
//! DiskScope never executes third-party uninstall command lines.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledApp {
    pub id: String,
    pub name: String,
    pub version: String,
    pub publisher: String,
    pub install_date: String,
    pub install_location: String,
    pub estimated_size: u64,
    pub source: String,
    pub has_uninstaller: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Hive {
    Hklm64,
    Hklm32,
    Hkcu,
}

impl Hive {
    fn tag(self) -> &'static str {
        match self {
            Hive::Hklm64 => "hklm64",
            Hive::Hklm32 => "hklm32",
            Hive::Hkcu => "hkcu",
        }
    }
    fn label(self) -> &'static str {
        match self {
            Hive::Hklm64 => "HKLM",
            Hive::Hklm32 => "HKLM (32-bit)",
            Hive::Hkcu => "HKCU",
        }
    }
    #[cfg(windows)]
    fn root(self) -> windows::Win32::System::Registry::HKEY {
        use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
        match self {
            Hive::Hklm64 | Hive::Hklm32 => HKEY_LOCAL_MACHINE,
            Hive::Hkcu => HKEY_CURRENT_USER,
        }
    }
    #[cfg(windows)]
    fn wow64_flag(self) -> u32 {
        use windows::Win32::System::Registry::{KEY_WOW64_32KEY, KEY_WOW64_64KEY};
        match self {
            Hive::Hklm64 => KEY_WOW64_64KEY.0,
            Hive::Hklm32 => KEY_WOW64_32KEY.0,
            Hive::Hkcu => 0,
        }
    }
    fn subkey(self) -> &'static str {
        match self {
            Hive::Hklm64 => r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
            Hive::Hklm32 => r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
            Hive::Hkcu => r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
        }
    }
}

const HIVES: [Hive; 3] = [Hive::Hklm64, Hive::Hklm32, Hive::Hkcu];

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn expand_env(text: &str) -> String {
    if !text.contains('%') { return text.to_string() }
    let mut out = String::with_capacity(text.len());
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '%' {
            if let Some(end) = (i + 1..chars.len()).find(|&j| chars[j] == '%') {
                let name: String = chars[i + 1..end].iter().collect();
                if !name.is_empty() {
                    if let Ok(val) = std::env::var(&name) {
                        out.push_str(&val);
                        i = end + 1;
                        continue;
                    }
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn encode_id(hive: Hive, key: &str) -> String {
    format!("{}:{}", hive.tag(), hex::encode(key.as_bytes()))
}

pub(crate) fn parse_app_id(id: &str) -> Option<(Hive, String)> {
    let (tag, hex_key) = id.split_once(':')?;
    let hive = match tag {
        "hklm64" => Hive::Hklm64,
        "hklm32" => Hive::Hklm32,
        "hkcu" => Hive::Hkcu,
        _ => return None,
    };
    let key = String::from_utf8(hex::decode(hex_key).ok()?).ok()?;
    if key.is_empty() || key.len() > 256 || key.contains('\\') || key.contains('/')
        || key.contains("..") || key.contains('\0') { return None }
    Some((hive, key))
}

/// Check whether an UninstallString contains a product code for MSI packages.
pub(crate) fn has_product_code(text: &str) -> bool {
    let bytes = text.as_bytes();
    for start in 0..bytes.len() {
        if bytes[start] != b'{' { continue }
        let end = start + 38;
        if end > bytes.len() || bytes[end - 1] != b'}' { continue }
        let gb = &bytes[start + 1..end - 1];
        if gb.len() == 36 && (0..36).all(|i| match i {
            8 | 13 | 18 | 23 => gb[i] == b'-',
            _ => gb[i].is_ascii_hexdigit(),
        }) { return true }
    }
    false
}

#[cfg(windows)]
mod win {
    use super::*;
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegEnumKeyW, RegOpenKeyExW, RegQueryValueExW,
        HKEY, KEY_READ, REG_DWORD, REG_EXPAND_SZ, REG_SAM_FLAGS, REG_SZ, REG_VALUE_TYPE,
    };

    pub(super) fn open_key(hive: Hive, subkey: &str) -> Option<HKEY> {
        let path = wide(subkey);
        let mut key = HKEY::default();
        let access = REG_SAM_FLAGS(KEY_READ.0 | hive.wow64_flag());
        if unsafe { RegOpenKeyExW(hive.root(), PCWSTR(path.as_ptr()), None, access, &mut key) }.is_ok() {
            Some(key)
        } else {
            None
        }
    }

    pub(super) fn enum_subkeys(key: HKEY) -> Vec<String> {
        let mut out = Vec::new();
        let mut idx = 0u32;
        loop {
            let mut buf = [0u16; 256];
            if unsafe { RegEnumKeyW(key, idx, Some(&mut buf)) }.is_err() { break }
            idx += 1;
            let s = String::from_utf16_lossy(&buf).trim_end_matches('\0').to_string();
            if !s.is_empty() { out.push(s) }
            if idx > 4096 { break }
        }
        out
    }

    fn query_value(key: HKEY, field: &str) -> Option<(REG_VALUE_TYPE, Vec<u16>)> {
        let name = wide(field);
        let mut kind = REG_VALUE_TYPE(0);
        let mut size = 0u32;
        let res = unsafe {
            RegQueryValueExW(key, PCWSTR(name.as_ptr()), None, Some(&mut kind), None, Some(&mut size))
        };
        if res.is_err() || size < 2 || size > 65536 { return None }
        let mut buf = vec![0u16; (size / 2) as usize];
        let mut actual = size;
        let res = unsafe {
            RegQueryValueExW(key, PCWSTR(name.as_ptr()), None, None,
                Some(buf.as_mut_ptr() as *mut u8), Some(&mut actual))
        };
        if res.is_err() { return None }
        buf.truncate((actual / 2) as usize);
        Some((kind, buf))
    }

    pub(super) fn reg_sz(key: HKEY, field: &str) -> Option<String> {
        let (kind, buf) = query_value(key, field)?;
        if kind != REG_SZ && kind != REG_EXPAND_SZ { return None }
        let raw = String::from_utf16_lossy(&buf).trim_end_matches('\0').to_string();
        Some(if kind == REG_EXPAND_SZ { expand_env(&raw) } else { raw })
    }

    pub(super) fn reg_dword(key: HKEY, field: &str) -> Option<u32> {
        let (kind, buf) = query_value(key, field)?;
        if kind != REG_DWORD || buf.len() < 2 { return None }
        Some(u32::from(buf[0]) | (u32::from(buf[1]) << 16))
    }

    pub(super) fn close_key(key: HKEY) {
        unsafe { let _ = RegCloseKey(key); }
    }
}

/// Enumerate installed applications from the three Uninstall registry views.
pub fn list_installed_apps() -> Vec<InstalledApp> {
    #[cfg(windows)]
    {
        let mut out: Vec<InstalledApp> = Vec::new();
        let mut seen: HashSet<(String, String)> = HashSet::new();
        for hive in HIVES {
            let Some(parent) = win::open_key(hive, hive.subkey()) else { continue };
            for key_name in win::enum_subkeys(parent) {
                let Some(key) = win::open_key(hive, &format!("{}\\{}", hive.subkey(), key_name)) else { continue };
                let name = win::reg_sz(key, "DisplayName").unwrap_or_default().trim().to_string();
                let is_system = win::reg_dword(key, "SystemComponent").unwrap_or(0) == 1;
                let parent_key = win::reg_sz(key, "ParentKeyName").unwrap_or_default();
                let release_type = win::reg_sz(key, "ReleaseType").unwrap_or_default();
                let version = win::reg_sz(key, "DisplayVersion").unwrap_or_default().trim().to_string();
                let publisher = win::reg_sz(key, "Publisher").unwrap_or_default().trim().to_string();
                let install_date = win::reg_sz(key, "InstallDate").unwrap_or_default().trim().to_string();
                let install_location = win::reg_sz(key, "InstallLocation").unwrap_or_default().trim().to_string();
                let estimated_size = win::reg_dword(key, "EstimatedSize").unwrap_or(0) as u64 * 1024;
                let uninstall = win::reg_sz(key, "UninstallString").unwrap_or_default();
                win::close_key(key);

                if name.is_empty() || is_system || !parent_key.is_empty() || !release_type.is_empty() { continue }
                let lower = name.to_ascii_lowercase();
                if lower.starts_with("hotfix") || lower.starts_with("security update")
                    || lower.starts_with("update for ") { continue }
                if !seen.insert((lower, version.to_ascii_lowercase())) { continue }
                out.push(InstalledApp {
                    id: encode_id(hive, &key_name),
                    name, version, publisher, install_date, install_location,
                    estimated_size, source: hive.label().into(),
                    has_uninstaller: !uninstall.trim().is_empty(),
                });
            }
            win::close_key(parent);
        }
        out.sort_by(|a, b| b.estimated_size.cmp(&a.estimated_size).then_with(|| a.name.cmp(&b.name)));
        out
    }
    #[cfg(not(windows))]
    Vec::new()
}

/// Open the built-in Windows Apps & features page so the user confirms uninstallation there.
/// No third-party uninstall command is ever executed by DiskScope.
pub fn open_uninstall_settings() -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let url = wide("ms-settings:appsfeatures");
        let ret = unsafe {
            ShellExecuteW(None, PCWSTR::null(), PCWSTR(url.as_ptr()),
                PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL)
        };
        if (ret.0 as isize) <= 32 {
            // Fall back to the classic Control Panel applet on older Windows builds.
            let classic = wide("appwiz.cpl");
            let ret2 = unsafe {
                ShellExecuteW(None, PCWSTR::null(), PCWSTR(classic.as_ptr()),
                    PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL)
            };
            if (ret2.0 as isize) <= 32 {
                return Err(format!("Unable to open Windows uninstall settings (code {})", ret2.0 as isize))
            }
        }
        Ok(())
    }
    #[cfg(not(windows))]
    Err("Windows only".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_id_roundtrip_and_reject_traversal() {
        let id = encode_id(Hive::Hklm64, "Microsoft Edge");
        assert_eq!(parse_app_id(&id), Some((Hive::Hklm64, "Microsoft Edge".into())));
        assert!(parse_app_id("hklm64:..\\evil").is_none());
        assert!(parse_app_id("unknown:4142").is_none());
        assert!(parse_app_id("hklm64:zzzz").is_none());
    }

    #[test]
    fn product_code_detection() {
        assert!(has_product_code("MsiExec.exe /I{12345678-1234-1234-1234-123456789ABC}"));
        assert!(!has_product_code("MsiExec.exe /I{12345678-1234-1234-1234-123456789ABZ}"));
        assert!(!has_product_code(r"C:\Program Files\App\unins000.exe"));
    }

    #[test]
    fn expand_environment_variables() {
        assert_eq!(expand_env("no vars"), "no vars");
        assert_eq!(expand_env("%UNKNOWN_DISKSCOPE_VAR%\\App"), "%UNKNOWN_DISKSCOPE_VAR%\\App");
    }

    /// Opt-in real-machine check: enumerate installed applications from the registry.
    #[test]
    #[ignore = "reads real machine registry"]
    fn test_real_installed_apps_enumeration() {
        let apps = list_installed_apps();
        assert!(!apps.is_empty(), "expected at least one installed application");
        println!("enumerated {} installed apps", apps.len());
        for a in apps.iter().take(10) {
            println!("  {} | {} | {} | {} | uninstaller={}", a.name, a.version, a.source, a.estimated_size, a.has_uninstaller);
        }
    }
}
