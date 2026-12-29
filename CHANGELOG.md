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
- **Regression tests**: `tests/search.test.mjs` with 99 assertions covering Everything syntax, path semantics, form filters, syntax errors, and performance (~8ms over 50k entries); `tests/policy.test.mjs` covering shared policy, cleanup risk, CSV formula escaping, HTML report signs, and virtual node contracts; `tests/server.test.mjs` covering local HTTP service auth, scanning, snapshots, diffs, hashing, and demo cleanup; plus 28 Rust unit tests (and 1 ignored Recycle Bin round-trip test plus 3 opt-in real-device checks) covering cleanup path safety, MFT runlist parsing and real data size, `$STANDARD_INFORMATION` modified/access timestamps, hard-link deduplication, small-file aggregation, root/virtual path normalization, depth-truncation stats, progress/cancellation control, shared policy, audit metadata parsing, hash authorization, scheduler interval validation, calendar scheduling, snapshot gzip compression, and snapshot diff contracts.
- **Shared policy**: `shared/policy.json` is the single source of truth for cleanup protection, scan exclusions, and category extensions across Rust, TypeScript, and Node engines.
- **Deep audit hardening**: fragmented `$MFT` runlist reading, real (not cluster-allocated) file sizes, DST-aware scheduled times, overlapping cleanup path dedupe, cached batch risk checks, and ref-based floating hover cards.
- **Phase 0 deliverables**: virtual scrolling for the directory list, cross-view hover linkage, persistent JSONL cleanup audit log with CSV export in the Report Center, and session-level `Ctrl+Z` undo restoring exact paths from the Recycle Bin; corrected scheduler notes in all 10 locales.
- **Phase 1 deliverables**: gzip-compressed snapshots (`.json.gz`) with backward-compatible plain `.json` reading and configurable retention; background scans with throttled progress events and cancel support; Settings dialog persisting custom exclusions, snapshot retention, and audit log toggle.
- **Phase 2 deliverables**: real last-access time (`atime`) from `$STANDARD_INFORMATION` +0x18 (and corrected `mtime` at +0x08), `da:` date queries, file aging analysis; wheel zoom, fit reset, `Alt+←` navigation, Ctrl/Shift multi-select and rubber-band selection; dark/light/system themes, configurable small-file aggregation and temp extensions, Standard/Compact/Diff report templates and JSON export; hard-link deduplication by MFT file reference, and timezone-correct conversion for arbitrary scheduler epochs.
- **Phase 3 (UNC & cloud)**: register UNC shares (`\\server\share`) and local cloud-sync folders (OneDrive, Dropbox, etc.) in Settings; they appear as distinct `NET` / `CLOUD` data sources and are scanned via recursive traversal (no MFT/UAC). Both source types are strictly read-only: cleanup and content-hash reads are rejected in Rust, TypeScript, and the Node service to protect remote/synced data. Added `npm run test:sources` verification harness with opt-in live cloud / UNC / SMART checks.
- **Phase 3 (performance & health)**: parallel MFT record parsing via `std::thread::scope` (4MB chunks split across up to 8 workers, preserving record order), low thread CPU priority and low volume I/O priority hint for scans; read-only disk health summary (`disk_health` IPC) using `IOCTL_STORAGE_QUERY_PROPERTY` (model, firmware, bus, temperature) and `IOCTL_STORAGE_PREDICT_FAILURE` (SMART) with graceful degradation on NVMe/virtual devices.
- **Phase 3 (owner search)**: Everything-style `owner:` / `!owner:` queries (account substring, exact SID, `owner:*`) resolved on demand via `resolve_owners` IPC with a process-wide SID→account cache; caller-owned `GetFileSecurityW` descriptor buffer avoids Win32-allocated SID freeing, keeping MFT scans fast while owner queries work on local, UNC, and cloud sources.
- **Phase 3 (remaining design gaps)**: multi-volume capacity strip with click-to-switch source; cooperative pause/resume for both MFT and recursive scans (`pause_scan` IPC); configurable double-click action for files (open with default app / reveal in Explorer / select only, persisted in settings); Everything File List (`.efu`) export in the Report Center for interop with Everything and WizTree.
- **Audit & optimization pass**: lightweight snapshot-list deserialization (metadata only, skips full trees); pause duration excluded from scan timing; elevated restart restricted to local drive letters; bounded IPC batch sizes and sanitized snapshot names; `owner:` backfill reuses prebuilt index entries instead of rebuilding the tree; EFU export leaves optional `Attributes` empty rather than claiming a fixed flag.
- **UI responsiveness fix**: drive enumeration now uses `GetLogicalDrives` with parallel, timeout-bounded capacity probes instead of sequential `Path::exists` / `GetDiskFreeSpaceExW` calls, preventing freezes on machines with slow or offline mapped network drives; long-running IPC commands run on blocking worker threads; mapped network drives are detected as read-only `unc` sources; added drive-detection loading state and an indeterminate scan progress indicator.
- **Documentation & license**: README, contributing guide, code of conduct, MIT license.

[0.0.1]: https://github.com/Zheng-Asky/diskscope/releases/tag/v0.0.1
