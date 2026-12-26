// Copyright (c) 2026 Asky Zheng. All rights reserved.
// Licensed under the MIT License (see LICENSE).

//! 报告中心：生成自包含 HTML 报告（内嵌 CSS，无外部依赖）
//! 前端拿到 HTML 字符串后可导出 .html 文件、或打印另存为 PDF
use crate::models::{DiffEntry, ScanResult};
use std::time::{SystemTime, UNIX_EPOCH};

fn fmt_bytes(n: u64) -> String {
    const U: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    if n == 0 { return "0 B".into() }
    let i = (n as f64).log(1024.0).floor() as usize;
    let i = i.min(U.len() - 1);
    let v = n as f64 / 1024f64.powi(i as i32);
    format!("{:.1} {}", v, U[i])
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
        .replace('"', "&quot;").replace('\\', "\\\\")
}

fn now_str() -> String {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    // 简易 UTC 时间格式化（报告里够用）
    let days = secs / 86400;
    let rem = secs % 86400;
    let (y, m, d) = civil_from_days(days as i64);
    format!("{:04}-{:02}-{:02} {:02}:{:02} UTC", y, m, d, rem / 3600, (rem % 3600) / 60)
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (y + if m <= 2 { 1 } else { 0 }, m, d)
}

const CSS: &str = r#"
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; color: #1a2230; background: #f5f7fa; line-height: 1.6; padding: 32px; }
.page { max-width: 960px; margin: 0 auto; background: #fff; border-radius: 12px; padding: 40px 48px; box-shadow: 0 2px 16px rgba(0,0,0,.06); }
h1 { font-size: 26px; font-weight: 600; color: #12263f; margin-bottom: 4px; }
.subtitle { color: #6b7a90; font-size: 13px; margin-bottom: 28px; }
h2 { font-size: 17px; font-weight: 600; color: #12263f; margin: 28px 0 12px; border-bottom: 2px solid #e8eef6; padding-bottom: 8px; }
.stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 8px; }
.stat { background: #f0f5fb; border-radius: 8px; padding: 14px 16px; }
.stat .label { font-size: 12px; color: #6b7a90; }
.stat .value { font-size: 22px; font-weight: 600; color: #1f5fa8; margin-top: 4px; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th { text-align: left; background: #f0f5fb; padding: 8px 10px; color: #4a5b73; font-weight: 600; }
td { padding: 7px 10px; border-bottom: 1px solid #eef2f7; }
td.num { text-align: right; font-variant-numeric: tabular-nums; }
.bar { display: inline-block; height: 8px; background: #4c9aff; border-radius: 4px; vertical-align: middle; margin-right: 8px; }
.badge { display: inline-block; padding: 1px 7px; border-radius: 4px; font-size: 11px; }
.badge.added { background: #e6f7ec; color: #1a7f37; }
.badge.grown { background: #fdeaea; color: #b42318; }
.badge.shrunk { background: #e7f4f5; color: #0e7490; }
.badge.removed { background: #f0f2f5; color: #667085; }
.footer { margin-top: 32px; padding-top: 16px; border-top: 1px solid #e8eef6; font-size: 11px; color: #98a5b8; }
@media print { body { background: #fff; padding: 0; } .page { box-shadow: none; padding: 0; max-width: none; } }
"#;

/// 生成完整 HTML 报告
pub fn generate_html(result: &ScanResult, diff: Option<&[DiffEntry]>) -> String {
    let mut h = String::new();
    h.push_str("<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"UTF-8\">");
    h.push_str("<title>DiskScope 磁盘空间分析报告</title><style>");
    h.push_str(CSS);
    h.push_str("</style></head><body><div class=\"page\">");

    h.push_str("<h1>DiskScope 磁盘空间分析报告</h1>");
    let engine = if result.meta.engine.is_empty() { "磁盘遍历" } else { &result.meta.engine };
    h.push_str(&format!("<div class=\"subtitle\">磁盘 {} · 生成于 {} · 引擎 {}</div>",
        esc(&result.meta.drive), now_str(), esc(engine)));

    // 概览
    h.push_str("<h2>一、扫描概览</h2><div class=\"stats\">");
    let total = result.meta.total_bytes;
    for (label, value) in [
        ("已用空间", fmt_bytes(total)),
        ("文件总数", result.meta.file_count.to_string()),
        ("文件夹数", result.meta.dir_count.to_string()),
        ("扫描耗时", format!("{} ms", result.meta.duration_ms)),
    ] {
        h.push_str(&format!("<div class=\"stat\"><div class=\"label\">{}</div><div class=\"value\">{}</div></div>", label, value));
    }
    h.push_str("</div>");

    // 类型分布
    h.push_str("<h2>二、文件类型分布</h2><table><thead><tr><th>类型</th><th>占用</th><th>文件数</th><th style=\"width:40%\">占比</th></tr></thead><tbody>");
    let stats_total: u64 = result.type_stats.iter().map(|s| s.bytes).sum();
    for s in &result.type_stats {
        let pct = if stats_total > 0 { s.bytes as f64 / stats_total as f64 * 100.0 } else { 0.0 };
        let cat = match s.category.as_str() {
            "video" => "视频", "image" => "图片", "document" => "文档", "archive" => "压缩包",
            "code" => "代码", "system" => "系统", "audio" => "音频", _ => "其他",
        };
        h.push_str(&format!("<tr><td>{}</td><td class=\"num\">{}</td><td class=\"num\">{}</td><td><span class=\"bar\" style=\"width:{}px\"></span>{:.1}%</td></tr>",
            cat, fmt_bytes(s.bytes), s.count, (pct * 2.0).max(1.0) as i32, pct));
    }
    h.push_str("</tbody></table>");

    // Top 大文件
    h.push_str("<h2>三、最大的文件（Top 20）</h2><table><thead><tr><th>#</th><th>文件名</th><th>大小</th><th>路径</th></tr></thead><tbody>");
    for (i, f) in result.top_files.iter().take(20).enumerate() {
        let cat = f.category.as_str();
        h.push_str(&format!("<tr><td>{}</td><td>{}</td><td class=\"num\">{}</td><td style=\"font-size:11px;color:#6b7a90;word-break:break-all\">{}</td></tr>",
            i + 1, esc(&f.name), fmt_bytes(f.size), esc(&f.path)));
        let _ = cat;
    }
    if result.top_files.is_empty() { h.push_str("<tr><td colspan=\"4\" style=\"color:#98a5b8\">无超过 50MB 的文件</td></tr>"); }
    h.push_str("</tbody></table>");

    // 快照对比
    if let Some(entries) = diff {
        h.push_str("<h2>四、快照对比变化</h2><table><thead><tr><th>类型</th><th>名称</th><th>变化量</th><th>路径</th></tr></thead><tbody>");
        for e in entries.iter().take(40) {
            let label = match e.kind.as_str() { "added" => "新增", "grown" => "增长", "shrunk" => "减少", _ => "移除" };
            h.push_str(&format!("<tr><td><span class=\"badge {}\">{}</span></td><td>{}</td><td class=\"num\">{}{}</td><td style=\"font-size:11px;color:#6b7a90;word-break:break-all\">{}</td></tr>",
                e.kind, label, esc(&e.name), if e.delta > 0 { "+" } else { "" }, fmt_bytes(e.delta.unsigned_abs()), esc(&e.path)));
        }
        if entries.is_empty() { h.push_str("<tr><td colspan=\"4\" style=\"color:#98a5b8\">无显著变化</td></tr>"); }
        h.push_str("</tbody></table>");
    }

    h.push_str("<div class=\"footer\">由 DiskScope 生成 · 本报告为静态快照，不包含实时数据</div>");
    h.push_str("</div></body></html>");
    h
}

/// 生成 CSV 文件清单
pub fn generate_csv(result: &ScanResult) -> String {
    let mut out = String::from("路径,名称,类型,大小(字节),文件数,修改时间(ms)\n");
    fn walk(n: &crate::models::FileNode, out: &mut String) {
        out.push_str(&format!("{},{},{},{},{},{}\n",
            n.path.replace('"', "\"\""), n.name.replace('"', "\"\""),
            n.node_type, n.size, n.file_count, n.mtime));
        if let Some(kids) = &n.children { for c in kids { walk(c, out) } }
    }
    walk(&result.root, &mut out);
    out
}
