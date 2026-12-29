// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

//! Scheduled scan scheduler: background thread scans periodically and saves snapshots automatically.
//! Emits the Tauri event scan-scheduled on completion.
use crate::engine;
use crate::models::{ScheduleConfig, Snapshot};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::Emitter;

struct WorkerState {
    stop: Arc<AtomicBool>,
    finished: Arc<AtomicBool>,
}

static WORKER_STATE: Mutex<Option<WorkerState>> = Mutex::new(None);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleEvent {
    pub ok: bool,
    pub drive: String,
    pub file_count: u64,
    pub total_bytes: u64,
    pub snapshot_id: String,
    pub scanned_at: u64,
    pub message: String,
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

/// Days since 1970-01-01 for a Gregorian date (Howard Hinnant's algorithm).
pub(crate) fn days_from_civil(y: i64, m: u64, d: u64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy as i64;
    era * 146097 + doe - 719468
}

/// Gregorian date from days since 1970-01-01.
pub(crate) fn civil_from_days(z: i64) -> (i64, u64, u64) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (y + if m <= 2 { 1 } else { 0 }, m as u64, d as u64)
}

pub(crate) fn days_in_month(y: i64, m: u64) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 { 29 } else { 28 },
        _ => 30,
    }
}

pub(crate) struct LocalTime {
    days: i64,
    pub(crate) offset_secs: i64,
}

pub(crate) fn local_time(utc_secs: u64) -> LocalTime {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{FILETIME, SYSTEMTIME};
        use windows::Win32::System::SystemInformation::GetLocalTime;
        use windows::Win32::System::Time::{FileTimeToSystemTime, SystemTimeToTzSpecificLocalTime};
        // Convert the requested UTC epoch (not necessarily "now") through the OS timezone
        // database so DST offsets are correct for any instant.
        let ticks = (utc_secs as u128 + 11644473600u128) * 10_000_000;
        let ft = FILETIME {
            dwLowDateTime: ticks as u32,
            dwHighDateTime: (ticks >> 32) as u32,
        };
        let mut utc = SYSTEMTIME::default();
        let mut st = SYSTEMTIME::default();
        let converted = unsafe {
            FileTimeToSystemTime(&ft, &mut utc).is_ok()
                && SystemTimeToTzSpecificLocalTime(None, &utc, &mut st).is_ok()
        };
        if !converted { st = unsafe { GetLocalTime() } }
        let days = days_from_civil(st.wYear as i64, st.wMonth as u64, st.wDay as u64);
        let as_utc = (days * 86400) + (st.wHour as i64 * 3600) + (st.wMinute as i64 * 60) + st.wSecond as i64;
        LocalTime { days, offset_secs: as_utc - utc_secs as i64 }
    }
    #[cfg(not(windows))]
    {
        // Non-Windows test hosts use UTC; Windows builds use the timezone database above.
        let t = utc_secs as i64;
        let days = t.div_euclid(86400);
        LocalTime { days, offset_secs: 0 }
    }
}

/// Convert a local civil date/time to a Unix epoch using the OS timezone database,
/// so daylight-saving transitions are handled per target day rather than using today's offset.
#[cfg(windows)]
fn local_to_epoch(y: i64, m: u32, d: u32, hour: u32, minute: u32) -> Option<u64> {
    use windows::Win32::Foundation::{FILETIME, SYSTEMTIME};
    use windows::Win32::System::Time::{SystemTimeToFileTime, TzSpecificLocalTimeToSystemTime};
    let st = SYSTEMTIME {
        wYear: y as u16, wMonth: m as u16, wDay: d as u16, wDayOfWeek: 0,
        wHour: hour as u16, wMinute: minute as u16, wSecond: 0, wMilliseconds: 0,
    };
    let mut utc = SYSTEMTIME::default();
    unsafe { TzSpecificLocalTimeToSystemTime(None, &st, &mut utc) }.ok()?;
    let mut ft = FILETIME::default();
    unsafe { SystemTimeToFileTime(&utc, &mut ft) }.ok()?;
    let ticks = ((ft.dwHighDateTime as u64) << 32) | ft.dwLowDateTime as u64;
    ticks.checked_sub(11644473600 * 10_000_000).map(|t| t / 10_000_000)
}

#[cfg(not(windows))]
fn local_to_epoch(y: i64, m: u32, d: u32, hour: u32, minute: u32) -> Option<u64> {
    // Non-Windows test hosts use UTC; Windows builds use TzSpecificLocalTimeToSystemTime above.
    let days = days_from_civil(y, m as u64, d as u64);
    Some((days * 86400 + hour as i64 * 3600 + minute as i64 * 60).max(0) as u64)
}

/// Compute the next scheduled Unix epoch strictly after `after_secs` (and after `now_secs`).
pub(crate) fn next_due(cfg: &ScheduleConfig, now_secs: u64, after_secs: u64) -> Option<u64> {
    let hour = cfg.hour.min(23);
    let minute = cfg.minute.min(59);
    let lt = local_time(now_secs);
    let floor = now_secs.max(after_secs);

    if let Some(rest) = cfg.interval.strip_prefix("hours:") {
        let n = rest.parse::<u64>().unwrap_or(24).clamp(1, 24 * 30);
        return Some(now_secs.saturating_add(n * 3600).max(floor + 1));
    }

    let max_days = match cfg.interval.as_str() {
        "daily" => 2,
        "weekly" => 8,
        "monthly" => 62,
        _ => return None,
    };
    let target_weekday = cfg.weekday.unwrap_or(1).min(6); // default Monday
    let target_dom = cfg.day_of_month.unwrap_or(1).clamp(1, 31);
    for delta in 0..=max_days {
        let d = lt.days + delta;
        let (y, m, dom) = civil_from_days(d);
        let weekday = (d + 4).rem_euclid(7) as u32; // 1970-01-01 = Thursday
        let day_ok = match cfg.interval.as_str() {
            "daily" => true,
            "weekly" => weekday == target_weekday,
            "monthly" => dom == target_dom.min(days_in_month(y, m)) as u64,
            _ => false,
        };
        if !day_ok { continue }
        let epoch = local_to_epoch(y, m as u32, dom as u32, hour, minute)
            .unwrap_or_else(|| (d * 86400 + hour as i64 * 3600 + minute as i64 * 60 - lt.offset_secs).max(0) as u64);
        if epoch > floor { return Some(epoch) }
    }
    None
}

/// Start the scheduler thread after the previous worker has exited.
/// Returns false if a previous scan is still winding down (prevents overlapping scans).
pub fn start(app: tauri::AppHandle, cfg: ScheduleConfig) -> bool {
    let prev_finished = stop();
    if let Some(finished) = prev_finished {
        // Wait briefly for the previous worker to finish before launching a new one.
        for _ in 0..200 {
            if finished.load(Ordering::SeqCst) { break }
            std::thread::sleep(Duration::from_millis(10));
        }
        if !finished.load(Ordering::SeqCst) { return false }
    }
    let flag = Arc::new(AtomicBool::new(true));
    let finished = Arc::new(AtomicBool::new(false));
    let worker_stop = flag.clone();
    let worker_finished = finished.clone();
    if let Ok(mut g) = WORKER_STATE.lock() {
        *g = Some(WorkerState { stop: flag, finished });
    }
    RUNNING.store(true, Ordering::SeqCst);

    let handle = std::thread::spawn(move || {
        let mut next_run = next_due(&cfg, now_secs(), 0);
        while worker_stop.load(Ordering::SeqCst) {
            let now = now_secs();
            if let Some(due) = next_run {
                if now >= due {
                    let secs = now;
                    let result = engine::scan(&cfg.drive, 7, 500_000, 150);
                    let nanos = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH).unwrap_or_default().subsec_nanos();
                    let id = format!("sched-{}-{:08x}-{:x}", secs, nanos, std::process::id());
                    let snap = Snapshot {
                        id: id.clone(), name: format!("Scheduled scan {}", secs),
                        created_at: secs * 1000, drive: Some(cfg.drive.clone()),
                        result: result.clone(),
                    };
                    let saved = crate::commands::snapshot_dir()
                        .and_then(|dir| crate::commands::write_snapshot(&dir, &id, &snap));

                    let ev = match saved {
                        Ok(()) => ScheduleEvent {
                            ok: true, drive: cfg.drive.clone(),
                            file_count: result.meta.file_count, total_bytes: result.meta.total_bytes,
                            snapshot_id: id, scanned_at: secs * 1000,
                            message: "Scheduled scan completed; snapshot saved".into(),
                        },
                        Err(e) => ScheduleEvent {
                            ok: false, drive: cfg.drive.clone(),
                            file_count: result.meta.file_count, total_bytes: result.meta.total_bytes,
                            snapshot_id: String::new(), scanned_at: secs * 1000,
                            message: format!("Scheduled scan completed but snapshot save failed: {}", e),
                        },
                    };
                    let _ = app.emit("scan-scheduled", ev);
                    next_run = next_due(&cfg, now_secs(), now);
                }
            }
            for _ in 0..10 {
                if !worker_stop.load(Ordering::SeqCst) { break }
                std::thread::sleep(Duration::from_secs(1));
            }
        }
        worker_finished.store(true, Ordering::SeqCst);
    });
    let _ = handle;
    true
}

static RUNNING: AtomicBool = AtomicBool::new(false);

/// Signal the scheduler to stop and return the previous worker's completion handle.
pub(crate) fn stop() -> Option<Arc<AtomicBool>> {
    RUNNING.store(false, Ordering::SeqCst);
    let state = WORKER_STATE.lock().ok().and_then(|mut g| g.take());
    state.map(|s| {
        s.stop.store(false, Ordering::SeqCst);
        s.finished
    })
}

pub fn is_running() -> bool {
    RUNNING.load(Ordering::SeqCst) && WORKER_STATE.lock().ok().and_then(|g| g.as_ref()
        .map(|s| s.stop.load(Ordering::SeqCst))).unwrap_or(false)
}
