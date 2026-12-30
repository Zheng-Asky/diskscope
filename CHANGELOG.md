<!--
Copyright (c) 2026 Asky Zheng. All rights reserved.
Licensed under the MIT License (see LICENSE).
-->

# Changelog

All notable changes to DiskScope are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.0.3] - 2026-12-30

Third full-project audit: safety boundaries, concurrency, and hot-path allocations.

### Fixed
- **Duplicate cleanup keeper safety**: `duplicateCleanupPaths` now compares keeper and candidate paths case-insensitively (Windows paths are case-insensitive) and skips a group entirely when no keeper is chosen, preventing accidental deletion of the retained copy.
- **Report blob leak**: closing the Report Center now revokes any pending download blob URLs, not only their timers.
- **Elevated readiness handshake**: `elevated-ready` is written only when `--scan` carried a valid drive letter, so an invalid argument can no longer cause the standard-privilege process to exit without a scan.
- **Corrupt duplicate groups**: Insight and Governance views guard against empty `files` arrays in loaded snapshots instead of crashing on `files[0]`.
- **Query prototype-key safety**: `size:`, `dm:`, `type:` and macro lookups use own-property checks so terms like `constructor` or `__proto__` produce clean empty results rather than `TypeError`.
- **HTML report class safety**: diff badge class lookup uses own-property checks against prototype keys.
- **Locale storage safety**: `detectLocale` validates the saved locale with an own-property check so tampered `localStorage` values cannot select a prototype key.

### Optimized
- **Batch cleanup safety cache**: `cleanup()` shares one reparse-prefix `RiskCache` across the entire batch instead of creating a new one per path, eliminating repeated `symlink_metadata` syscalls; `resolved_final_path` starts with a 4 KiB buffer and grows only when needed.
- **Batch owner resolution**: settings are loaded once per `resolve_owners` batch instead of re-reading `settings.json` for every path (up to 4,000 reads per batch).
- **SHA-256 dedupe buffer reuse**: Rust and Node hash engines allocate the 1 MiB read buffer once per batch instead of per file.
- **MFT record fixup**: `fixup_record_into` reuses a per-worker buffer across records, avoiding one heap allocation and 1 KiB copy per MFT record; malformed records are validated before copying.
- **Snapshot diff**: iterates both node maps directly instead of building and sorting a merged key vector for every node.
- **Recursive traversal**: fast atomic pause check avoids a mutex lock per entry, and file category is computed once per file instead of twice.
- **Diagnostics & search cache**: `debug_log` creates its directory once; compiled-query LRU refreshes TTL on hits.
- **Parallel scan event subscription**: the four Tauri event listeners are subscribed in parallel (3s total fallback instead of up to 12s), and subscriptions that resolve after a timeout are released immediately.
- **Disk health descriptor bounds**: string offsets in `STORAGE_DEVICE_DESCRIPTOR` must lie past the 36-byte header.
- **Hash dedupe authorization cache**: batch hash dedupe shares one reparse-prefix `RiskCache` across all candidate paths.
- **Cleanup parent coverage**: a directory is recorded as deleted only after the Recycle Bin operation succeeds, so a failed parent no longer suppresses cleanup of its children.
- **Governance render stability**: a stable empty-array fallback prevents a render loop when a snapshot omits `duplicateGroups`.
- **Pause timing consistency**: `ScanControl::elapsed_ms` reads under `pause_lock` so concurrent pause/resume settlement cannot transiently include paused time.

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

## [0.0.2] - 2026-12-30

### Added
- **Phase 3 (remaining design gaps)**: multi-volume capacity strip with click-to-switch source; cooperative pause/resume for both MFT and recursive scans (`pause_scan` IPC); configurable double-click action for files (open with default app / reveal in Explorer / select only, persisted in settings); Everything File List (`.efu`) export in the Report Center for interop with Everything and WizTree.
- **Audit & optimization pass**: lightweight snapshot-list deserialization (metadata only, skips full trees); pause duration excluded from scan timing; elevated restart restricted to local drive letters; bounded IPC batch sizes and sanitized snapshot names; `owner:` backfill reuses prebuilt index entries instead of rebuilding the tree; EFU export leaves optional `Attributes` empty rather than claiming a fixed flag.
- **UI responsiveness fix**: drive enumeration now uses `GetLogicalDrives` with parallel, timeout-bounded capacity probes instead of sequential `Path::exists` / `GetDiskFreeSpaceExW` calls, preventing freezes on machines with slow or offline mapped network drives; long-running IPC commands run on blocking worker threads; mapped network drives are detected as read-only `unc` sources; added drive-detection loading state and an indeterminate scan progress indicator.
- **Elevation restart fix**: quote the executable path in `ShellExecuteW` so `--scan <drive>` survives installation paths containing spaces; isolate the elevated process's WebView2 user data folder (`EBWebView-elevated`) to avoid `0x8007139F` startup crashes while the standard process exits; run elevation off the async runtime; persist uncaught panics to `%APPDATA%\DiskScope\crash.log`; show an explicit banner explaining why administrator permission is requested (direct NTFS `$MFT` reading for second-level scans) with a standard-privilege fallback button.
- **Auto-scan after elevation fix**: consume the one-shot `getPendingScan` result with a single-read guard and an explicit tick so the scan effect always fires even when `loadDrives` already selected the same drive letter; add a synchronous scan lock to prevent duplicate triggers; emit an immediate `starting` progress event bypassing the 150ms throttle so scanning feedback appears instantly; add lightweight `%APPDATA%\DiskScope\debug.log` diagnostics for startup, elevation, and scan troubleshooting.
- **Drive & scan reliability**: mapped network drives (`DRIVE_REMOTE`) bypass MFT direct read and use read-only recursive traversal (verified on `X:` with 1505 entries); `is_admin` uses `TokenElevation` instead of the deprecated `IsUserAnAdmin`; `scan_drive_async` catches panics and emits `scan-failed` so the UI never waits forever; elevated restart waits up to 5s for an `elevated-ready` handshake before exiting the standard process and falls back to standard-privilege scanning on timeout.
- **Scan diagnostics & event fallback**: frontend `doScan` / `scanAsync` emit lightweight trace lines to `%APPDATA%\DiskScope\debug.log`; event subscription is bounded by a 3s timeout and falls back to direct `scan_drive` IPC if the event channel is unavailable, so scanning still completes without live progress.
- **Event channel fix**: add Tauri 2 `capabilities/default.json` granting `core:event:allow-listen` / `allow-unlisten` / `allow-emit` / `allow-emit-to` so `listen('scan-progress'|'scan-complete')` succeeds and real-time progress, pause, and resume work; keep the bounded-timeout direct `scan_drive` fallback for resilience.
- **Mapped network drives after elevation**: discover `HKCU\Network` drive mappings (persisted in settings) and expose them as read-only UNC sources when Windows hides standard-user drive letters from elevated processes; validate and scan them via their UNC paths.
- **Treemap tile mode**: switch the Treemap to WizTree-style solid, edge-to-edge square tiles colored by dominant file type (including folders), top-left labels with size, 2-level nesting, and sliver suppression; fix the `dm:today` search test around midnight.
- **Installed applications & uninstall handoff**: read-only enumeration of `HKLM`, `WOW6432Node` and `HKCU` Uninstall registry entries (name, version, publisher, install date, registered size, source) with search, sorting, and size totals; opens Windows Apps & features for user-confirmed uninstallation without executing third-party uninstall commands; open install folder and add install location to the cleanup list (Recycle Bin + risk check + audit + undo); 10 locales updated.
- **Review fixes**: Explorer reveal now opens directories instead of selecting them, mapped network drive metadata stays in sync with `HKCU\Network` when mappings are removed, and scan event timeout timers are cleared on settle.
- **Bottom layout overlap fix**: `TreeList` now measures its scroll viewport with `ResizeObserver` instead of hard-coding a 172px height, so the file list can no longer overflow onto the volume strip or status bar on high-DPI / small viewports; flex/grid min-height constraints hardened across `.main`, `.viz-area`, `.lower-area`, `.tree-list`, `.tree-body` and `.legend`; toast moved below the top bar so it never covers bottom controls.
- **Documentation & license**: README, contributing guide, code of conduct, MIT license.

[0.0.1]: https://github.com/Zheng-Asky/diskscope/releases/tag/v0.0.1
