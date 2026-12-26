// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

mod cleanup;
mod commands;
mod engine;
mod hash;
mod models;
mod report;
mod schedule;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run(pending_scan: Option<String>) {
    tauri::Builder::default()
        .manage(commands::PendingScan(std::sync::Mutex::new(pending_scan)))
        .invoke_handler(tauri::generate_handler![
            commands::health,
            commands::is_admin,
            commands::get_pending_scan,
            commands::restart_as_admin,
            commands::list_drives,
            commands::scan_drive,
            commands::list_snapshots,
            commands::save_snapshot,
            commands::load_snapshot,
            commands::delete_snapshot,
            commands::compare_snapshot,
            commands::compare_snapshots,
            commands::cleanup_demo,
            commands::cleanup_files,
            commands::check_risk,
            commands::open_file,
            commands::generate_html_report,
            commands::generate_csv_report,
            commands::hash_duplicates,
            commands::configure_schedule,
            commands::schedule_status,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    /// Verify command JSON field naming matches the frontend types.ts contract (camelCase)
    #[test]
    fn test_command_scan_contract() {
        let r = crate::commands::scan_drive("G:".into(), None, None, None);
        let j = serde_json::to_value(&r).unwrap();
        let keys: Vec<&str> = j.as_object().unwrap().keys().map(|s| s.as_str()).collect();
        assert!(keys.contains(&"typeStats"), "Fields should be camelCase");
        assert!(keys.contains(&"topFiles"), "Fields should be camelCase");
        let meta = &j["meta"];
        assert!(meta["scannedAt"].is_u64(), "scannedAt should exist");
        assert!(meta["durationMs"].is_u64(), "durationMs should exist");
        assert!(meta["engine"].is_string(), "engine should exist");
    }
}
