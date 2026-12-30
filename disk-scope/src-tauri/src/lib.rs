// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

mod apps;
mod audit;
mod cleanup;
mod commands;
mod disk_health;
mod engine;
mod hash;
mod models;
mod owners;
mod policy;
mod schedule;
mod settings;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run(pending_scan: Option<String>) {
    // Capture validity before moving pending_scan into Tauri state; the setup closure
    // must be 'static and cannot borrow the local option.
    let elevated_scan = pending_scan.is_some();
    tauri::Builder::default()
        .setup(move |app| {
            crate::settings::apply(&crate::settings::load());
            commands::restore_schedule(app.handle().clone());
            commands::debug_log("app setup ok");
            // Only confirm readiness when --scan actually carried a valid drive;
            // otherwise the waiting standard-privilege process would exit with no scan scheduled.
            if elevated_scan {
                commands::write_elevated_ready();
            }
            Ok(())
        })
        .manage(commands::PendingScan(std::sync::Mutex::new(pending_scan)))
        .invoke_handler(tauri::generate_handler![
            commands::health,
            commands::log_ui,
            commands::disk_health,
            commands::resolve_owners,
            commands::is_admin,
            commands::get_pending_scan,
            commands::restart_as_admin,
            commands::list_drives,
            commands::scan_drive,
            commands::scan_drive_async,
            commands::cancel_scan,
            commands::pause_scan,
            commands::list_snapshots,
            commands::save_snapshot,
            commands::load_snapshot,
            commands::delete_snapshot,
            commands::compare_snapshot,
            commands::compare_snapshots,
            commands::cleanup_files,
            commands::get_cleanup_log,
            commands::can_undo_cleanup,
            commands::undo_cleanup,
            commands::check_risk,
            commands::check_risk_batch,
            commands::open_file,
            commands::reveal_in_explorer,
            commands::hash_duplicates,
            commands::configure_schedule,
            commands::get_schedule_config,
            commands::schedule_status,
            commands::get_settings,
            commands::save_settings,
            commands::list_installed_apps,
            commands::open_uninstall_settings,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use crate::models::*;

    fn make_result(drive: &str, total_bytes: u64, root_total: u64, files: &[(&str, u64)]) -> ScanResult {
        let children: Vec<FileNode> = files.iter().map(|(name, size)| FileNode {
            id: (*name).into(), name: (*name).rsplit('\\').next().unwrap_or(*name).into(),
            path: (*name).into(), node_type: "file".into(), size: *size, total: *size,
            file_count: 0, mtime: 0, atime: 0, category: FileCategory::Other, children: None,
        }).collect();
        ScanResult {
            meta: ScanMeta {
                drive: drive.into(), scanned_at: 0, duration_ms: 0, file_count: children.len() as u64,
                dir_count: 1, total_bytes, truncated: false, skipped: Vec::new(),
                engine: "test".into(),
            },
            root: FileNode {
                id: drive.into(), name: drive.into(), path: format!("{}\\", drive),
                node_type: "dir".into(), size: 0, total: root_total, file_count: children.len() as u64,
                mtime: 0, atime: 0, category: FileCategory::Other, children: Some(children),
            },
            type_stats: Vec::new(), top_files: Vec::new(), duplicate_groups: Vec::new(),
        }
    }

    /// Verify ScanResult JSON field naming matches the frontend types.ts contract (camelCase)
    /// without depending on any local drive letter.
    #[test]
    fn test_scan_result_contract() {
        let r = make_result("C:", 0, 0, &[]);
        let j = serde_json::to_value(&r).unwrap();
        let keys: Vec<&str> = j.as_object().unwrap().keys().map(|s| s.as_str()).collect();
        assert!(keys.contains(&"typeStats"), "Fields should be camelCase");
        assert!(keys.contains(&"topFiles"), "Fields should be camelCase");
        let meta = &j["meta"];
        assert!(meta["scannedAt"].is_u64(), "scannedAt should exist");
        assert!(meta["durationMs"].is_u64(), "durationMs should exist");
        assert!(meta["engine"].is_string(), "engine should exist");
    }

    /// C1/H8 regression: canonicalization blocks `..` traversal and protects system trees on all drives,
    /// while allowing legitimate cleanup inside user profile directories (Temp, Downloads, AppData).
    #[test]
    fn test_cleanup_path_normalization_and_protection() {
        let blocked = [
            "C:\\Temp\\..\\Windows\\System32\\config\\SAM",
            "C:/temp/../PROGRAM FILES/app.exe",
            "C:\\Users",
            "C:\\Users\\me",
            "C:\\Users\\me\\NTUSER.DAT",
            "C:\\",
            "C:/",
            "C:\\pagefile.sys",
            "C:\\hiberfil.sys",
            "D:\\Windows\\System32\\driver.sys",
            "D:\\Program Files\\app.exe",
            "D:\\pagefile.sys",
            "\\\\server\\share\\file.txt",
            "C:relative\\file.txt",
        ];
        for p in blocked {
            assert!(crate::cleanup::is_safe_to_delete(p).is_err(), "should reject: {p}");
            assert_eq!(crate::cleanup::risk_level(p), "protected", "risk should be protected: {p}");
        }
        let allowed = [
            "C:\\Temp\\user\\a.txt",
            "C:\\Users\\zheng\\AppData\\Local\\Temp\\TMP123\\file.tmp",
            "C:\\Users\\zheng\\Downloads\\duplicate.docx",
            "C:/Users/zheng/Desktop/report.pdf",
            "D:\\Data\\report.docx",
            "E:\\Work\\sub\\file.bin",
        ];
        for p in allowed {
            assert!(crate::cleanup::is_safe_to_delete(p).is_ok(), "should allow: {p}");
            assert_eq!(crate::cleanup::risk_level(p), "safe", "risk should be safe: {p}");
        }
        assert_eq!(
            crate::cleanup::normalize_path("C:\\Temp\\..\\Data\\a.txt").unwrap(),
            std::path::PathBuf::from("C:\\Data\\a.txt")
        );
    }

    /// M8 regression: shared policy.json drives classification and exclusion consistently.
    #[test]
    fn test_shared_policy_contract() {
        assert_eq!(crate::models::FileCategory::from_ext("mp4"), crate::models::FileCategory::Video);
        assert_eq!(crate::models::FileCategory::from_ext(".TS"), crate::models::FileCategory::Code);
        assert_eq!(crate::models::FileCategory::from_ext("docx"), crate::models::FileCategory::Document);
        assert_eq!(crate::models::FileCategory::from_ext("unknownxyz"), crate::models::FileCategory::Other);
        assert!(crate::policy::is_excluded("node_modules"));
        assert!(crate::policy::is_excluded("$recycle.bin"));
    }

    /// H4 regression: civil date conversions and month lengths used by the scheduler.
    #[test]
    fn test_schedule_calendar_helpers() {
        assert_eq!(crate::schedule::days_from_civil(1970, 1, 1), 0);
        assert_eq!((0i64 + 4).rem_euclid(7), 4, "1970-01-01 was Thursday");
        for (y, m, d) in [(1970, 1, 1), (2024, 2, 29), (2026, 12, 28), (2031, 3, 15)] {
            let days = crate::schedule::days_from_civil(y, m, d);
            assert_eq!(crate::schedule::civil_from_days(days), (y, m, d));
        }
        assert_eq!(crate::schedule::days_in_month(2024, 2), 29);
        assert_eq!(crate::schedule::days_in_month(2026, 2), 28);
        assert_eq!(crate::schedule::days_in_month(2000, 2), 29);
        assert_eq!(crate::schedule::days_in_month(1900, 2), 28);
        assert_eq!(crate::schedule::days_in_month(2026, 4), 30);
    }

    /// H4 regression: daily/weekly/monthly/hourly schedules produce a future local due time.
    #[test]
    fn test_schedule_next_due() {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();

        let daily = ScheduleConfig {
            enabled: true, drive: "C:".into(), interval: "daily".into(),
            hour: 3, minute: 15, weekday: None, day_of_month: None,
        };
        let due = crate::schedule::next_due(&daily, now, 0).unwrap();
        assert!(due > now);
        assert!(due <= now + 2 * 86400);
        let offset = crate::schedule::local_time(due).offset_secs;
        let local = (due as i64 + offset).rem_euclid(86400);
        assert_eq!(local, 3 * 3600 + 15 * 60);

        let weekly = ScheduleConfig {
            interval: "weekly".into(), hour: 23, minute: 59,
            weekday: Some(5), ..daily.clone()
        };
        let due = crate::schedule::next_due(&weekly, now, 0).unwrap();
        assert!(due > now && due <= now + 8 * 86400);
        let offset = crate::schedule::local_time(due).offset_secs;
        let days = (due as i64 + offset).div_euclid(86400);
        assert_eq!((days + 4).rem_euclid(7), 5, "weekly due must land on Friday");
        assert_eq!((due as i64 + offset).rem_euclid(86400), 23 * 3600 + 59 * 60);

        let monthly = ScheduleConfig {
            interval: "monthly".into(), day_of_month: Some(31), ..daily.clone()
        };
        let due = crate::schedule::next_due(&monthly, now, 0).unwrap();
        assert!(due > now && due <= now + 62 * 86400);
        let offset = crate::schedule::local_time(due).offset_secs;
        let (_, _, dom) = crate::schedule::civil_from_days((due as i64 + offset).div_euclid(86400));
        assert!(dom == 31 || dom == 30 || dom == 29 || dom == 28, "clamped month end");

        let hourly = ScheduleConfig { interval: "hours:6".into(), ..daily.clone() };
        let due = crate::schedule::next_due(&hourly, now, 0).unwrap();
        assert!(due >= now + 6 * 3600 && due <= now + 6 * 3600 + 5);
    }

    /// H1/M10 regression: snapshot diffs take the path union, emit one Total usage row,
    /// use saturating deltas, and reject cross-drive comparisons.
    #[test]
    fn test_diff_results_union_and_total_usage() {
        let a = make_result("C:", 900, 300, &[("C:\\a.txt", 100), ("C:\\b.txt", 200)]);
        let b = make_result("C:", 1000, 200, &[("C:\\a.txt", 150), ("C:\\c.txt", 50)]);
        let d = crate::commands::diff_results(&a, &b).unwrap();
        assert!(d.iter().any(|e| e.path == "C:\\b.txt" && e.kind == "removed" && e.delta == -200));
        assert!(d.iter().any(|e| e.path == "C:\\c.txt" && e.kind == "added" && e.delta == 50));
        assert!(d.iter().any(|e| e.path == "C:\\a.txt" && e.kind == "grown" && e.delta == 50));
        assert_eq!(d.iter().filter(|e| e.path == "__total_usage__").count(), 1);
        assert_eq!(d.iter().find(|e| e.path == "__total_usage__").unwrap().delta, 100);

        // When metadata total matches the root total on both sides, no extra Total usage row is emitted.
        let c = make_result("C:", 200, 200, &[("C:\\a.txt", 150), ("C:\\c.txt", 50)]);
        let d_after = make_result("C:", 300, 300, &[("C:\\a.txt", 250), ("C:\\c.txt", 50)]);
        let d2 = crate::commands::diff_results(&c, &d_after).unwrap();
        assert_eq!(d2.iter().filter(|e| e.path == "__total_usage__").count(), 0);
        assert!(d2.iter().any(|e| e.path == "C:\\a.txt" && e.delta == 100));

        let other = make_result("D:", 0, 0, &[]);
        assert!(crate::commands::diff_results(&a, &other).is_err());

        // Case differences in drive letter or directory name must not produce false added/removed pairs.
        let upper = make_result("C:", 950, 350, &[("C:\\A.TXT", 150), ("C:\\b.txt", 200)]);
        let d_upper = crate::commands::diff_results(&a, &upper).unwrap();
        assert_eq!(d_upper.iter().filter(|e| e.kind == "added" || e.kind == "removed").count(), 0);
        assert!(d_upper.iter().any(|e| e.path.eq_ignore_ascii_case("C:\\a.txt") && e.delta == 50));
    }

    /// 2nd-round H1 regression: excluded directories and all their descendants must be pruned,
    /// never reattached to the drive root with fabricated paths. NTFS metadata files are excluded too.
    #[test]
    fn test_mft_excluded_descendants_pruned() {
        use crate::engine::mft::{prune_excluded, MftEntry};
        let e = |file_ref, parent_ref, name: &str, is_dir, size| MftEntry {
            file_ref, parent_ref, name: name.into(), is_dir, size, mtime: 0, atime: 0,
        };
        let entries = vec![
            e(5, 5, "", true, 0),
            e(100, 5, "$Recycle.Bin", true, 0),
            e(101, 100, "S-1-5-21", true, 0),
            e(102, 101, "secret.docx", false, 4096),
            e(200, 5, "Work", true, 0),
            e(201, 200, "node_modules", true, 0),
            e(202, 201, "pkg.js", false, 512),
            e(203, 200, "report.docx", false, 2048),
            e(1, 5, "$MFT", false, 9999),
        ];
        let kept = prune_excluded(entries);
        let names: Vec<&str> = kept.iter().map(|x| x.name.as_str()).collect();
        assert_eq!(names, vec!["", "Work", "report.docx"]);
    }

    /// Virtual aggregation nodes under a drive root must not carry a double separator.
    #[test]
    fn test_virtual_node_path_normalization() {
        use crate::models::FileCategory;
        let dummy = FileNode {
            id: "C:\\a.txt".into(), name: "a.txt".into(), path: "C:\\a.txt".into(),
            node_type: "file".into(), size: 10, total: 10, file_count: 1, mtime: 0, atime: 0,
            category: FileCategory::Other, children: None,
        };
        let v = crate::engine::make_virtual_node("C:\\", vec![dummy.clone(), dummy]);
        assert_eq!(v.path, r"C:\__others__");
        assert_eq!(v.id, v.path);
        assert_eq!(v.node_type, "virtual");
        assert_eq!(v.total, 20);
    }

    /// Small-file aggregation keeps directory totals while hiding tiny files behind a virtual node.
    #[test]
    fn test_small_file_aggregation() {
        let f = |name: &str, size: u64| FileNode {
            id: format!("C:\\{}", name), name: name.into(), path: format!("C:\\{}", name),
            node_type: "file".into(), size, total: size, file_count: 1, mtime: 0, atime: 0,
            category: FileCategory::Other, children: None,
        };
        let mut root = FileNode {
            id: "C:\\".into(), name: "C:".into(), path: "C:\\".into(),
            node_type: "dir".into(), size: 0, total: 1024 + 20, file_count: 3,
            mtime: 0, atime: 0, category: FileCategory::Other,
            children: Some(vec![f("a.tmp", 10), f("b.tmp", 10), f("big.bin", 1024)]),
        };
        crate::engine::aggregate_small_files(&mut root, 100);
        let kids = root.children.as_ref().unwrap();
        assert_eq!(kids.len(), 2);
        let v = kids.iter().find(|c| c.node_type == "virtual").unwrap();
        assert_eq!(v.total, 20);
        assert_eq!(v.file_count, 2);
        assert!(v.path.contains("__others__"));
        assert_eq!(root.total, 1044);
    }

    /// Scheduler must reject unknown or out-of-range intervals rather than idling forever.
    #[test]
    fn test_schedule_interval_validation() {
        assert!(crate::commands::validate_interval("daily"));
        assert!(crate::commands::validate_interval("weekly"));
        assert!(crate::commands::validate_interval("monthly"));
        assert!(crate::commands::validate_interval("hours:1"));
        assert!(crate::commands::validate_interval("hours:720"));
        assert!(!crate::commands::validate_interval("hours:0"));
        assert!(!crate::commands::validate_interval("hours:721"));
        assert!(!crate::commands::validate_interval("hourly"));
    }

    /// Nested cleanup paths must be recognized as already covered by a deleted parent.
    #[test]
    fn test_cleanup_covered_by_parent() {
        let deleted = vec![r"c:\users\zheng\appdata\local\temp\dir".to_string()];
        assert!(crate::cleanup::covered_by_parent(r"c:\users\zheng\appdata\local\temp\dir\a.txt", &deleted));
        assert!(!crate::cleanup::covered_by_parent(r"c:\users\zheng\appdata\local\temp\dir2\a.txt", &deleted));
        assert!(!crate::cleanup::covered_by_parent(r"c:\users\zheng\appdata\local\temp", &deleted));
    }

    /// User exclusion rules merge with the built-in policy without removing base rules.
    #[test]
    fn test_user_exclusion_override() {
        crate::policy::set_user_excluded(&["build_output".into(), "  CACHE_DIR ".into()]);
        assert!(crate::policy::is_excluded("build_output"));
        assert!(crate::policy::is_excluded("cache_dir"));
        assert!(crate::policy::is_excluded("node_modules"));
        assert!(!crate::policy::is_excluded("regular_folder"));
        crate::policy::set_user_excluded(&[]);
    }

    /// ScanControl cancels cooperatively and throttles progress events.
    #[test]
    fn test_scan_control_cancel_and_throttle() {
        use crate::engine::{ScanControl, ScanProgress};
        use std::sync::{Arc, Mutex};
        let control = Arc::new(ScanControl::new());
        let events = Arc::new(Mutex::new(Vec::<ScanProgress>::new()));
        let sink_events = events.clone();
        let sink: crate::engine::ProgressSink = Arc::new(move |p| sink_events.lock().unwrap().push(p));
        for _ in 0..20 {
            control.emit("C:", "traversing", 1, 100, Some(sink.as_ref()));
        }
        assert!(events.lock().unwrap().len() <= 1, "progress must be throttled");
        assert!(!control.canceled());
        control.request_cancel();
        assert!(control.canceled());
    }

    /// Snapshots are stored gzip-compressed; legacy plain .json files remain readable.
    #[test]
    fn test_snapshot_gzip_roundtrip_and_legacy() {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().subsec_nanos();
        let dir = std::env::temp_dir().join(format!("diskscope-snap-test-{}-{:x}", std::process::id(), nanos));
        std::fs::create_dir_all(&dir).unwrap();
        let r = make_result("C:", 100, 100, &[("C:\\a.txt", 100)]);
        let snap = Snapshot {
            id: "s1".into(), name: "n".into(), created_at: 1,
            drive: Some("C:".into()), result: r,
        };
        crate::commands::write_snapshot(&dir, "s1", &snap).unwrap();
        let bytes = std::fs::read(dir.join("s1.json.gz")).unwrap();
        assert_eq!(&bytes[0..2], &[0x1f, 0x8b], "gzip magic header");
        std::fs::write(dir.join("s2.json"), serde_json::to_string(&snap).unwrap()).unwrap();
        assert_eq!(crate::commands::load_snapshot_from(&dir, "s1").unwrap().name, "n");
        assert_eq!(crate::commands::load_snapshot_from(&dir, "s2").unwrap().name, "n");
        let listed = crate::commands::list_snapshots_from(&dir).unwrap();
        assert_eq!(listed.len(), 2);
        for item in &listed {
            assert_eq!(item.result.meta.total_bytes, 100);
            assert_eq!(item.result.meta.file_count, 1);
            assert!(item.result.root.children.as_ref().unwrap().is_empty(),
                "list_snapshots must return metadata only, not full trees");
        }
        assert_eq!(crate::commands::load_snapshot_from(&dir, "s1").unwrap().result.root.children.as_ref().unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 2nd-round H3 regression: hash reads are bounded to authorized scanned drives
    /// and pass the cleanup safety boundary.
    #[test]
    fn test_hash_path_authorization() {
        crate::commands::authorize_drive("C:");
        assert!(crate::commands::is_authorized_file("C:\\DiskScopeTestDir\\a.txt"));
        assert!(!crate::commands::is_authorized_file("C:\\Windows\\System32\\config\\SAM"));
        assert!(!crate::commands::is_authorized_file("C:\\DiskScopeTestDir\\..\\Windows\\win.ini"));
        assert!(!crate::commands::is_authorized_file("C:\\pagefile.sys"));
        assert!(!crate::commands::is_authorized_file("D:\\DiskScopeTestDir\\a.txt"));
    }

    /// UNC shares and cloud-sync folders are scan-only: cleanup and hash authorization must reject them.
    #[test]
    fn test_network_and_cloud_sources_are_read_only() {
        crate::policy::set_cloud_roots(&[r"C:\Users\Alice\OneDrive".into()]);
        assert!(crate::cleanup::is_safe_to_delete(r"\\nas\media\movie.mkv").is_err());
        assert!(crate::cleanup::is_safe_to_delete(r"C:\Users\Alice\OneDrive\docs\a.docx").is_err());
        assert_eq!(crate::cleanup::risk_level(r"C:\Users\Alice\OneDrive\docs\a.docx"), "protected");
        assert!(crate::cleanup::is_safe_to_delete(r"C:\Users\Alice\Documents\a.docx").is_ok());
        assert!(!crate::commands::is_authorized_file(r"\\nas\media\movie.mkv"));
        assert!(!crate::commands::is_authorized_file(r"C:\Users\Alice\OneDrive\docs\a.docx"));
        // Restore empty cloud roots so other tests are unaffected.
        crate::policy::set_cloud_roots(&[]);
    }

    /// Path normalization for UNC shares and registered network/cloud sources.
    #[test]
    fn test_network_and_cloud_drive_validation() {
        assert_eq!(crate::engine::drive_root(r"\\nas\media"), r"\\nas\media");
        assert_eq!(crate::engine::drive_root(r"C:\Users\Alice\OneDrive"), r"C:\Users\Alice\OneDrive");
        assert_eq!(crate::engine::drive_root("C:"), r"C:\");
        // No sources registered by default, so arbitrary UNC/cloud paths are rejected.
        assert!(crate::commands::validate_drive(r"\\nas\media").is_err());
        assert!(crate::commands::validate_drive(r"C:\Users\Alice\OneDrive").is_err());
        assert_eq!(crate::commands::validate_drive("c:").unwrap(), "C:");
    }

    /// Registered UNC shares and cloud folders pass validation and appear in the drive list
    /// with distinct kinds, while cleanup/hash authorization still rejects them.
    #[test]
    fn test_registered_network_and_cloud_sources() {
        let settings = crate::settings::AppSettings {
            unc_roots: vec![r"\\nas\media".into()],
            cloud_roots: vec![r"C:\Users\Alice\OneDrive".into()],
            ..Default::default()
        };
        assert_eq!(crate::commands::validate_drive_with(r"\\nas\media\", &settings).unwrap(), r"\\nas\media");
        assert_eq!(crate::commands::validate_drive_with(r"//nas/media/", &settings).unwrap(), r"\\nas\media");
        assert_eq!(crate::commands::validate_drive_with(r"C:\Users\Alice\OneDrive\", &settings).unwrap(), r"C:\Users\Alice\OneDrive");
        assert!(crate::commands::validate_drive_with(r"\\other\share", &settings).is_err());
        assert!(crate::commands::validate_drive_with(r"\\nas\media\sub", &settings).is_err());
        // Cloud enumeration uses a local path; UNC enumeration is intentionally not touched here.
        let cloud_only = crate::settings::AppSettings {
            unc_roots: Vec::new(),
            cloud_roots: settings.cloud_roots.clone(),
            ..settings.clone()
        };
        let drives = crate::engine::list_drives_with(&cloud_only);
        let cloud = drives.iter().find(|d| d.kind == "cloud").expect("cloud source must be listed");
        assert_eq!(cloud.name, r"C:\Users\Alice\OneDrive");
        assert_eq!(cloud.label, "OneDrive");
        assert_eq!(crate::commands::validate_drive_with(&cloud.name, &settings).unwrap(), cloud.name);
        // Elevated restart accepts local drive letters only, never UNC or cloud sources.
        assert_eq!(crate::commands::validate_elevated_drive("c:", &settings).unwrap(), "C:");
        assert!(crate::commands::validate_elevated_drive(r"\\nas\media", &settings).is_err());
        assert!(crate::commands::validate_elevated_drive(r"C:\Users\Alice\OneDrive", &settings).is_err());

        // Mapped network drives from HKCU\Network appear as read-only UNC sources even
        // when the current process cannot see their drive letters (after UAC elevation).
        // Use a letter that is not a local logical drive so the mapped-UNC fallback is exercised.
        let mapped = crate::settings::AppSettings {
            mapped_network_drives: vec![crate::settings::MappedNetworkDrive {
                letter: "W:".into(), remote: r"\\nas\archive".into(),
            }],
            ..Default::default()
        };
        let mapped_drives = crate::engine::list_drives_with(&mapped);
        assert!(mapped_drives.iter().any(|d| d.name == r"\\nas\archive" && d.kind == "unc"));
        assert_eq!(crate::commands::validate_drive_with(r"\\nas\archive", &mapped).unwrap(), r"\\nas\archive");
    }

    /// Opt-in real-machine check: scan the local OneDrive folder with the Rust engine (read-only).
    /// Run: cargo test --lib test_real_cloud_folder_rust_scan_read_only -- --ignored --nocapture
    #[test]
    #[ignore = "reads the local OneDrive folder on this machine; no writes or deletions"]
    fn test_real_cloud_folder_rust_scan_read_only() {
        let home = std::env::var("USERPROFILE").unwrap_or_default();
        let root = std::path::PathBuf::from(home).join("OneDrive");
        if !root.exists() { eprintln!("OneDrive not present on this machine; nothing scanned"); return }
        let p = root.to_string_lossy().into_owned();
        let settings = crate::settings::AppSettings {
            cloud_roots: vec![p.clone()], ..Default::default()
        };
        assert_eq!(crate::commands::validate_drive_with(&p, &settings).unwrap(), p);
        crate::policy::set_cloud_roots(&[p.clone()]);
        let res = crate::engine::scan(&p, 4, 5000, 100);
        assert_eq!(res.meta.drive, p);
        assert!(res.meta.engine.contains("network/cloud"), "unexpected engine: {}", res.meta.engine);
        assert!(crate::cleanup::is_safe_to_delete(&format!("{}\\anything.txt", p)).is_err());
        crate::policy::set_cloud_roots(&[]);
        eprintln!("Rust cloud scan: {} files, {} bytes, engine={}",
            res.meta.file_count, res.meta.total_bytes, res.meta.engine);
    }

    /// Opt-in read-only hardware check on this machine.
    #[test]
    #[ignore = "queries local storage SMART via IOCTL (read-only)"]
    fn test_real_disk_health_query() {
        for drive in ["C:", "D:", "E:"] {
            let h = crate::disk_health::query_drive_health(drive);
            eprintln!("{} => status={} bus={} vendor={} model={} fw={} temp={:?} smart={}/{}",
                h.drive, h.status, h.bus, h.vendor, h.model, h.firmware, h.temperature_c,
                h.smart_supported, h.smart_failing);
        }
    }

    /// Opt-in real-machine check: bounded drive enumeration must not stall on network drives.
    #[test]
    #[ignore = "queries local and network drive capacities on this machine"]
    fn test_real_drive_enumeration_bounded() {
        let start = std::time::Instant::now();
        let drives = crate::engine::list_drives_with(&crate::settings::AppSettings::default());
        let elapsed = start.elapsed();
        eprintln!("enumerated {} drives in {}ms: {:?}", drives.len(), elapsed.as_millis(),
            drives.iter().map(|d| (d.name.as_str(), d.total, d.kind.as_str())).collect::<Vec<_>>());
        assert!(elapsed < std::time::Duration::from_secs(2), "drive enumeration must not block the UI");
        assert!(drives.iter().any(|d| d.name == "C:"), "system drive must be listed");
    }

    /// Opt-in real-machine check: detect mapped drives from HKCU\Network.
    #[test]
    #[ignore = "reads HKCU\\Network on this machine"]
    fn test_real_mapped_drives_detection() {
        let drives = crate::settings::detect_mapped_drives();
        eprintln!("detected mapped drives: {:?}", drives);
        assert!(drives.iter().any(|d| d.letter == "X:" && d.remote == r"\\datacenter\DataCenter"));
    }

    /// Opt-in real-machine check: scan a mapped network drive with bounded traversal.
    #[test]
    #[ignore = "reads the local mapped network drive X: (read-only)"]
    fn test_real_network_drive_scan() {
        let root = r"X:\";
        if !std::path::Path::new(root).exists() { eprintln!("X: not present; nothing scanned"); return }
        let res = crate::engine::scan_with_progress(root, 1, 2_000, 50, None, None)
            .expect("network drive scan must complete");
        assert!(res.meta.engine.contains("read-only"), "network drive must use read-only traversal: {}", res.meta.engine);
        assert!(res.root.file_count > 0, "network drive root must contain entries");
        eprintln!("network drive scan: {} files, engine={}", res.meta.file_count, res.meta.engine);
    }

    /// Opt-in real-machine check: resolve the owner of a local Windows file.
    #[test]
    #[ignore = "reads local file owner metadata (read-only)"]
    fn test_real_owner_resolution() {
        crate::commands::authorize_drive("C:");
        let p = r"C:\Windows\notepad.exe";
        let owners = crate::commands::resolve_owners_blocking(vec![p.into()]);
        eprintln!("{} => {:?}", p, owners);
        assert!(owners.contains_key(p), "owner should resolve for an existing system file");
        assert!(!owners[p].is_empty());
    }
}
