// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

//! On-demand file owner resolution for Everything-style `owner:` queries.
//! Resolving ACLs during a full MFT scan would add hundreds of thousands of Win32 calls,
//! so owners are resolved only when a query needs them and cached by SID string.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

static SID_CACHE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn sid_cache() -> &'static Mutex<HashMap<String, String>> {
    SID_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Format a resolved owner account as `DOMAIN\Name` (or just `Name` when domain is empty).
fn format_account(domain: &str, name: &str) -> String {
    if domain.is_empty() { name.to_string() }
    else { format!("{}\\{}", domain, name) }
}

#[cfg(windows)]
fn from_wide(p: *const u16) -> String {
    if p.is_null() { return String::new() }
    let mut len = 0usize;
    while unsafe { *p.add(len) } != 0 { len += 1 }
    String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(p, len) })
}

#[cfg(windows)]
fn sid_to_account(sid: windows::Win32::Security::PSID) -> String {
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{HLOCAL, LocalFree};
    use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
    use windows::Win32::Security::{LookupAccountSidW, SID_NAME_USE};

    let mut str_sid = PWSTR::null();
    let sid_str = if unsafe { ConvertSidToStringSidW(sid, &mut str_sid) }.is_ok() {
        let s = from_wide(str_sid.0);
        unsafe { let _ = LocalFree(Some(HLOCAL(str_sid.0 as *mut std::ffi::c_void))); }
        s
    } else {
        String::new()
    };
    if !sid_str.is_empty() {
        if let Some(cached) = sid_cache().lock().ok().and_then(|g| g.get(&sid_str).cloned()) {
            return cached;
        }
    }
    let mut name_len = 0u32;
    let mut dom_len = 0u32;
    let mut sid_use = SID_NAME_USE::default();
    // First call sizes the buffers (returns ERROR_INSUFFICIENT_BUFFER).
    let _ = unsafe {
        LookupAccountSidW(PCWSTR::null(), sid, None, &mut name_len, None, &mut dom_len, &mut sid_use)
    };
    let mut name = vec![0u16; (name_len as usize).max(1) + 1];
    let mut domain = vec![0u16; (dom_len as usize).max(1) + 1];
    let resolved = unsafe {
        LookupAccountSidW(
            PCWSTR::null(), sid,
            Some(PWSTR(name.as_mut_ptr())), &mut name_len,
            Some(PWSTR(domain.as_mut_ptr())), &mut dom_len,
            &mut sid_use,
        )
    }.is_ok();
    let account = if resolved {
        format_account(&from_wide(domain.as_ptr()), &from_wide(name.as_ptr()))
    } else {
        sid_str.clone()
    };
    let account = if account.is_empty() { sid_str.clone() } else { account };
    if !sid_str.is_empty() {
        if let Ok(mut g) = sid_cache().lock() { g.insert(sid_str, account.clone()); }
    }
    account
}

#[cfg(windows)]
fn owner_of_path(path: &str) -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::Security::{
        GetFileSecurityW, GetSecurityDescriptorOwner, OWNER_SECURITY_INFORMATION,
        PSECURITY_DESCRIPTOR, PSID,
    };

    let w: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    let mut needed = 0u32;
    // Caller-owned descriptor buffer: no Win32-allocated SID to free.
    let _ = unsafe {
        GetFileSecurityW(PCWSTR(w.as_ptr()), OWNER_SECURITY_INFORMATION.0,
            None::<PSECURITY_DESCRIPTOR>, 0, &mut needed)
    };
    if needed == 0 { return None }
    let mut buf = vec![0u8; needed as usize];
    let ok = unsafe {
        GetFileSecurityW(PCWSTR(w.as_ptr()), OWNER_SECURITY_INFORMATION.0,
            Some(PSECURITY_DESCRIPTOR(buf.as_mut_ptr() as *mut _)), needed, &mut needed)
    }.as_bool();
    if !ok { return None }
    let mut sid = PSID(std::ptr::null_mut());
    let mut defaulted = windows::core::BOOL(0);
    if unsafe { GetSecurityDescriptorOwner(
        PSECURITY_DESCRIPTOR(buf.as_ptr() as *mut _), &mut sid, &mut defaulted,
    ) }.is_err() || sid.0.is_null() {
        return None
    }
    let account = sid_to_account(sid);
    if account.is_empty() { None } else { Some(account) }
}

#[cfg(not(windows))]
fn owner_of_path(_path: &str) -> Option<String> { None }

/// Resolve owners for a batch of paths that passed the readable-source check.
/// Only paths whose owner could be resolved are returned; SID lookups are cached across batches.
pub fn resolve_owners(paths: Vec<String>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    if paths.is_empty() { return out }
    // Load settings once for the whole batch instead of re-reading settings.json per path.
    let settings = crate::settings::load();
    for p in paths {
        if out.contains_key(&p) || !crate::commands::is_readable_source_with(&p, &settings) { continue }
        if let Some(owner) = owner_of_path(&p) { out.insert(p, owner); }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_owner_account_formatting_and_empty_resolution() {
        assert_eq!(format_account("DESKTOP-PC", "alice"), r"DESKTOP-PC\alice");
        assert_eq!(format_account("", "Everyone"), "Everyone");
        assert!(resolve_owners(vec![r"\\unregistered\share\a.txt".into()]).is_empty());
    }
}
