// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::Write;
use std::path::PathBuf;

/// Persist uncaught panics because release builds run without a console window.
fn install_crash_hook() {
    std::panic::set_hook(Box::new(|info| {
        let line = format!("[DiskScope] panic: {}\n", info);
        if let Ok(appdata) = std::env::var("APPDATA") {
            let dir = PathBuf::from(appdata).join("DiskScope");
            if std::fs::create_dir_all(&dir).is_ok() {
                if let Ok(mut file) = std::fs::OpenOptions::new()
                    .create(true).append(true).open(dir.join("crash.log"))
                {
                    let _ = file.write_all(line.as_bytes());
                }
            }
        }
    }));
}

fn main() {
    install_crash_hook();
    // Parse --scan <drive>: run a scan automatically after an elevated restart
    let args: Vec<String> = std::env::args().collect();
    let mut pending = None;
    for (i, a) in args.iter().enumerate() {
        if a == "--scan" {
            if let Some(d) = args.get(i + 1) {
                let b = d.trim().as_bytes();
                if b.len() == 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
                    pending = Some(format!("{}:", (b[0] as char).to_ascii_uppercase()));
                }
                break;
            }
        }
    }
    if pending.is_some() {
        // Isolate the elevated WebView2 profile from the exiting standard-privilege process.
        // Sharing the profile can fail with 0x8007139F ("wrong state") while the old instance
        // still holds the directory lock, making the elevated window exit immediately.
        let profile = std::env::var("APPDATA")
            .map(|p| PathBuf::from(p).join("DiskScope").join("EBWebView-elevated"))
            .unwrap_or_else(|_| std::env::temp_dir().join("diskscope-ebwebview-elevated"));
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", profile);
    }
    diskscope_lib::run(pending)
}
