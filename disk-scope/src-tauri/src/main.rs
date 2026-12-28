// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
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
    diskscope_lib::run(pending)
}
