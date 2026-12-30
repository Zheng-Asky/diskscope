// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

//! Read-only disk identity and SMART failure-prediction summary for local volumes.
//! Uses IOCTL_STORAGE_QUERY_PROPERTY and IOCTL_STORAGE_PREDICT_FAILURE; all failures
//! degrade gracefully to an "unsupported" or "unknown" status without affecting scans.
use crate::models::DiskHealth;

const IOCTL_STORAGE_QUERY_PROPERTY: u32 = 0x002D_1400;
const IOCTL_STORAGE_PREDICT_FAILURE: u32 = 0x002D_1100;
const STORAGE_DEVICE_PROPERTY: u32 = 0;
const STORAGE_DEVICE_TEMPERATURE_PROPERTY: u32 = 51;

/// STORAGE_BUS_TYPE per ntddstor.h (Windows 10/11 SDK).
fn bus_name(code: i32) -> &'static str {
    match code {
        1 => "SCSI", 2 => "ATAPI", 3 => "ATA", 4 => "IEEE 1394",
        5 => "SSA", 6 => "Fibre", 7 => "USB", 8 => "RAID",
        9 => "iSCSI", 10 => "SAS", 11 => "SATA", 12 => "SD",
        13 => "MMC", 14 => "Virtual", 15 => "File-backed Virtual",
        16 => "Spaces", 17 => "NVMe", 18 => "SCM", 19 => "UFS",
        20 => "NVMe-oF", _ => "Unknown",
    }
}

fn cstr(buf: &[u8], offset: u32) -> String {
    if offset == 0 { return String::new() }
    let start = offset as usize;
    // STORAGE_DEVICE_DESCRIPTOR strings start after the 36-byte fixed header;
    // a smaller offset would point into header fields and produce garbage strings.
    if start < 36 || start >= buf.len() { return String::new() }
    let end = buf[start..].iter().position(|&b| b == 0).map(|p| start + p).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[start..end]).trim().to_string()
}

/// Parse a STORAGE_DEVICE_DESCRIPTOR buffer (offsets per ntddstor.h).
/// Pure function so the layout can be regression-tested without hardware.
fn parse_descriptor(buf: &[u8]) -> (String, String, String, bool, String) {
    if buf.len() < 36 { return Default::default() }
    let vendor = cstr(buf, u32::from_le_bytes(buf[12..16].try_into().unwrap_or([0; 4])));
    let model = cstr(buf, u32::from_le_bytes(buf[16..20].try_into().unwrap_or([0; 4])));
    let firmware = cstr(buf, u32::from_le_bytes(buf[20..24].try_into().unwrap_or([0; 4])));
    let removable = buf[10] != 0;
    let bus = bus_name(i32::from_le_bytes(buf[28..32].try_into().unwrap_or([0; 4])));
    (vendor, model, firmware, removable, bus.to_string())
}

fn empty(drive: &str, status: &str) -> DiskHealth {
    DiskHealth {
        drive: drive.into(), vendor: String::new(), model: String::new(),
        firmware: String::new(), bus: String::new(), removable: false,
        smart_supported: false, smart_failing: false, temperature_c: None,
        status: status.into(),
    }
}

/// Query identity + SMART failure prediction for a local drive such as "C:".
pub fn query_drive_health(drive: &str) -> DiskHealth {
    let letter = drive.trim().as_bytes();
    if letter.len() != 2 || !letter[0].is_ascii_alphabetic() || letter[1] != b':' {
        return empty(drive, "unsupported");
    }
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::Storage::FileSystem::{
            CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ, FILE_SHARE_WRITE,
            OPEN_EXISTING,
        };
        use windows::Win32::System::IO::DeviceIoControl;

        let path = format!(r"\\.\{}", drive.trim());
        let wpath: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
        let handle = unsafe {
            CreateFileW(
                PCWSTR(wpath.as_ptr()), 0, // FILE_ANY_ACCESS IOCTLs work without admin privileges
                FILE_SHARE_READ | FILE_SHARE_WRITE, None, OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL, None,
            )
        };
        if let Err(e) = handle {
            let mut h = empty(drive, "unsupported");
            h.status = format!("unsupported: {}", e.code().0);
            return h;
        }
        let handle = handle.unwrap();
        let mut out = vec![0u8; 4096];
        let mut ret = 0u32;
        let mut query = [0u8; 12]; // STORAGE_PROPERTY_QUERY: PropertyId + QueryType
        query[0..4].copy_from_slice(&STORAGE_DEVICE_PROPERTY.to_le_bytes());
        let desc_ok = unsafe {
            DeviceIoControl(
                handle, IOCTL_STORAGE_QUERY_PROPERTY,
                Some(query.as_ptr() as *const std::ffi::c_void), query.len() as u32,
                Some(out.as_mut_ptr() as *mut std::ffi::c_void), out.len() as u32,
                Some(&mut ret), None::<*mut windows::Win32::System::IO::OVERLAPPED>,
            )
        }.is_ok() && ret >= 36;

        let mut health = if desc_ok {
            let (vendor, model, firmware, removable, bus) = parse_descriptor(&out[..ret as usize]);
            DiskHealth {
                drive: drive.into(), vendor, model, firmware, bus, removable,
                smart_supported: false, smart_failing: false, temperature_c: None,
                status: "unknown".into(),
            }
        } else {
            empty(drive, "unsupported")
        };

        // NVMe and modern SATA drives expose composite temperature via StorageDeviceTemperatureProperty.
        query[0..4].copy_from_slice(&STORAGE_DEVICE_TEMPERATURE_PROPERTY.to_le_bytes());
        let mut temp_ret = 0u32;
        let temp_ok = unsafe {
            DeviceIoControl(
                handle, IOCTL_STORAGE_QUERY_PROPERTY,
                Some(query.as_ptr() as *const std::ffi::c_void), query.len() as u32,
                Some(out.as_mut_ptr() as *mut std::ffi::c_void), out.len() as u32,
                Some(&mut temp_ret), None::<*mut windows::Win32::System::IO::OVERLAPPED>,
            )
        }.is_ok() && temp_ret >= 28;
        if temp_ok {
            let raw = i16::from_le_bytes(out[26..28].try_into().unwrap_or([0; 2]));
            // -0x8000 == STORAGE_TEMPERATURE_VALUE_NOT_REPORTED
            if raw != -0x8000 && (-40..=150).contains(&i32::from(raw)) {
                health.temperature_c = Some(i32::from(raw));
            }
        }

        // STORAGE_PREDICT_FAILURE: ULONG PredictFailure + 512 vendor-specific bytes.
        let mut smart = [0u8; 516];
        let mut smart_ret = 0u32;
        let smart_ok = unsafe {
            DeviceIoControl(
                handle, IOCTL_STORAGE_PREDICT_FAILURE,
                None, 0,
                Some(smart.as_mut_ptr() as *mut std::ffi::c_void), smart.len() as u32,
                Some(&mut smart_ret), None::<*mut windows::Win32::System::IO::OVERLAPPED>,
            )
        }.is_ok() && smart_ret >= 4;

        if smart_ok {
            let failing = u32::from_le_bytes(smart[0..4].try_into().unwrap_or([0; 4])) != 0;
            health.smart_supported = true;
            health.smart_failing = failing;
            health.status = if failing { "warning".into() } else { "ok".into() };
        }
        unsafe { let _ = CloseHandle(handle); }
        health
    }
    #[cfg(not(windows))]
    {
        empty(drive, "unsupported")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_storage_device_descriptor() {
        let mut buf = vec![0u8; 128];
        buf[10] = 0; // not removable
        buf[12..16].copy_from_slice(&64u32.to_le_bytes());
        buf[16..20].copy_from_slice(&72u32.to_le_bytes());
        buf[20..24].copy_from_slice(&96u32.to_le_bytes());
        buf[28..32].copy_from_slice(&17i32.to_le_bytes()); // NVMe (BusTypeNvme)
        for (i, b) in b"NVME".iter().enumerate() { buf[64 + i] = *b }
        for (i, b) in b"Example SSD".iter().enumerate() { buf[72 + i] = *b }
        for (i, b) in b"1.0".iter().enumerate() { buf[96 + i] = *b }
        let (vendor, model, fw, removable, bus) = parse_descriptor(&buf);
        assert_eq!(vendor, "NVME");
        assert_eq!(model, "Example SSD");
        assert_eq!(fw, "1.0");
        assert!(!removable);
        assert_eq!(bus, "NVMe");
        assert_eq!(bus_name(11), "SATA");
        assert_eq!(bus_name(17), "NVMe");
        assert_eq!(query_drive_health(r"\\nas\share").status, "unsupported");
    }
}
