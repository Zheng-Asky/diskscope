// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

//! Scheduled scan scheduler: background thread scans periodically and saves snapshots automatically
//! Emits the Tauri event scan-scheduled on completion
use crate::engine;
use crate::models::{ScheduleConfig, Snapshot};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::Emitter;

static RUNNING: AtomicBool = AtomicBool::new(false);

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

    // Local time (simplified: UTC+8 for Chinese users by default; sufficient for prototype)
fn local_hm(secs: u64) -> (u32, u32, u32) {
    let t = secs + 8 * 3600;
    let day = t / 86400;
    let rem = t % 86400;
    (day as u32, (rem / 3600) as u32, ((rem % 3600) / 60) as u32)
}

fn should_run(cfg: &ScheduleConfig, last_day: u32, day: u32, hour: u32, minute: u32) -> bool {
    if !cfg.enabled { return false }
    if hour != cfg.hour || minute < cfg.minute || minute >= cfg.minute + 2 { return false }
    match cfg.interval.as_str() {
        "daily" => day != last_day,
        "weekly" => day != last_day && (day % 7) == 0,
        "monthly" => day != last_day && day % 30 == 0,
        s if s.starts_with("hours:") => {
            let n = s[6..].parse::<u64>().unwrap_or(24).max(1);
            // Every N hours: approximate check (prototype checks every minute, triggering near the hour)
            (now_secs() / 3600) % n == 0 && minute < 2
        }
        _ => false,
    }
}

/// Start the scheduler thread (repeated calls stop the previous one first)
pub fn start(app: tauri::AppHandle, cfg: ScheduleConfig) {
    RUNNING.store(false, Ordering::SeqCst);
    std::thread::sleep(Duration::from_millis(100));
    RUNNING.store(true, Ordering::SeqCst);
    let flag = Arc::new(AtomicBool::new(true));
    let stop = flag.clone();

    std::thread::spawn(move || {
        let mut last_day = 0u32;
        while RUNNING.load(Ordering::SeqCst) && stop.load(Ordering::SeqCst) {
            let secs = now_secs();
            let (day, hour, minute) = local_hm(secs);
            if should_run(&cfg, last_day, day, hour, minute) {
                last_day = day;
                let result = engine::scan(&cfg.drive, 7, 500_000, 150);
                let id = format!("sched-{}", secs);
                let snap = Snapshot {
                    id: id.clone(), name: format!("Scheduled scan {}", secs),
                    created_at: secs * 1000, drive: Some(cfg.drive.clone()), result: result.clone(),
                };
                let dir = std::env::temp_dir().join("diskscope-snapshots");
                let _ = std::fs::create_dir_all(&dir);
                let _ = std::fs::write(dir.join(format!("{}.json", id)),
                    serde_json::to_string(&snap).unwrap_or_default());

                let ev = ScheduleEvent {
                    ok: true, drive: cfg.drive.clone(), file_count: result.meta.file_count,
                    total_bytes: result.meta.total_bytes, snapshot_id: id,
                    scanned_at: secs * 1000,
                    message: "Scheduled scan completed; snapshot saved".into(),
                };
                let _ = app.emit("scan-scheduled", ev);
            }
            std::thread::sleep(Duration::from_secs(30));
        }
    });
}

pub fn stop() { RUNNING.store(false, Ordering::SeqCst) }
pub fn is_running() -> bool { RUNNING.load(Ordering::SeqCst) }
