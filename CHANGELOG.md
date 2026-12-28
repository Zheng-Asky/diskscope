<!--
Copyright (c) 2026 Asky Zheng. All rights reserved.
Licensed under the MIT License (see LICENSE).
-->

# Changelog

All notable changes to DiskScope are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [0.0.1] - 2026-12-25

First open-source release.

### Added
- **Rust + Tauri 2 desktop engine** with direct NTFS `$MFT` reading (`FSCTL_GET_NTFS_VOLUME_DATA`, batched MFT records, USA fixup) and automatic recursive fallback under standard privileges.
- **On-demand elevation**: `asInvoker` manifest (no UAC on launch); silent privilege check + single UAC prompt on Scan, then automatic elevated scan.
- **Three visualizations**: squarified Treemap with nested hierarchy, Block view, multi-color Sunburst with in-place hover highlight; unified hover cards replacing native tooltips.
- **Everything-style query engine**: boolean operators (`space`/`|`/`!`), `< >` grouping, quoted phrases, wildcards with whole-filename default, `path:`, trailing `\` folder scope, drive scopes, `!.`, `size:` (exact & ranges), `ext:`, `dm:`/`dc:`/`da:`, `startwith:`, `endwith:`, `parent:`, `infolder:`, `nosubfolders:`, `len:`, `empty:`, `root:`, `count:`, `file:`/`folder:`, `case:`, `wfn:`, `ww:`, `regex:`, live syntax validation.
- **Shared search index** across top bar, search panel, bottom list, and visualizations; exact match count, sorting, locate-and-drill, double-click to open files with default app.
- **Safe cleanup**: cleanup list, risk grading, confirmation, Recycle Bin deletion (`SHFileOperationW + FOF_ALLOWUNDO`), path whitelist & system-directory protection, rescan after cleanup.
- **Governance center**: SHA-256 content-hash duplicate detection, large files, temp files, batch selection.
- **Reports & history**: HTML / CSV export, print-to-PDF, snapshot library, snapshot diff (current vs snapshot & snapshot vs snapshot), trend charts, daily/weekly/monthly scheduled scans, smart folders.
- **Regression tests**: `tests/search.test.mjs` with 91 assertions covering Everything syntax, path semantics, form filters, syntax errors, and performance (~8ms over 50k entries); `tests/policy.test.mjs` covering shared policy, cleanup risk, CSV formula escaping, HTML report signs, and virtual node contracts; `tests/server.test.mjs` covering local HTTP service auth, scanning, snapshots, diffs, hashing, and demo cleanup; plus 15 Rust unit tests covering cleanup path safety, MFT runlist parsing and real data size, root/virtual path normalization, depth-truncation stats, shared policy, hash authorization, scheduler interval validation, calendar scheduling, and snapshot diff contracts.
- **Shared policy**: `shared/policy.json` is the single source of truth for cleanup protection, scan exclusions, and category extensions across Rust, TypeScript, and Node engines.
- **Deep audit hardening**: fragmented `$MFT` runlist reading, real (not cluster-allocated) file sizes, DST-aware scheduled times, overlapping cleanup path dedupe, cached batch risk checks, and ref-based floating hover cards.
- **Documentation & license**: README, contributing guide, code of conduct, MIT license.

[0.0.1]: https://github.com/Zheng-Asky/diskscope/releases/tag/v0.0.1
