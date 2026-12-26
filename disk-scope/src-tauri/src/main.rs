// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // 解析 --scan <drive>：提权重启后自动执行扫描
    let args: Vec<String> = std::env::args().collect();
    let mut pending = None;
    for (i, a) in args.iter().enumerate() {
        if a == "--scan" {
            if let Some(d) = args.get(i + 1) {
                pending = Some(d.clone());
                break;
            }
        }
    }
    diskscope_lib::run(pending)
}
