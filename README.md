<!--
Copyright (c) 2026 Asky Zheng. All rights reserved.
Licensed under the MIT License (see LICENSE).
-->

# DiskScope · Visual Disk Space Analyzer

[![Version](https://img.shields.io/badge/version-0.0.3-blue.svg)](./CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078D4.svg)](./README.md)
[![Stack](https://img.shields.io/badge/stack-Rust%20%2B%20Tauri%202%20%2B%20React-orange.svg)](./disk-scope)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](./CONTRIBUTING.md)

Running out of disk space again, with no idea where tens of gigabytes went?  
**DiskScope exposes every byte in seconds with direct NTFS MFT reading, instant-to-grasp visualizations, and Everything-style search.**

It is a **fully open-source, ad-free, unbundled, auditable** Windows desktop app built with Rust + Tauri 2. With administrator privileges it reads NTFS `$MFT` directly for second-level full-volume scans; cleanup **really moves files to the Recycle Bin (recoverable)** behind a strict path whitelist and system-directory protection.

---

## ✨ Why DiskScope

| Capability | DiskScope 0.0.3 |
|---|---|
| **Scan speed** | Direct NTFS `$MFT` parsing (`FSCTL_GET_NTFS_VOLUME_DATA`, batched MFT records, USA fixup) — ~seconds for 410k files as admin; automatic graceful fallback to recursive traversal under standard privileges |
| **UAC experience** | Launching **never prompts UAC**; clicking *Scan* silently checks privileges and requests elevation once only when needed, then resumes scanning automatically; scans support pause / resume / cancel |
| **Three visualizations** | Squarified Treemap (nested hierarchy), Block view, multi-color Sunburst; in-place hover highlight, no distracting native tooltips |
| **Search** | Homegrown Everything-style query engine: `space=AND`, `\|=OR`, `!=NOT`, `< >` grouping, `*.png`, `path:`, `size:>10mb`, `size:10mb..`, `size:..1mb`, `dm:2days..7days`, `depth:`, `childcount:`, `ext:!png`, `parent:`, `infolder:`, `regex:`, `!.` and more; compiled predicates + prebuilt index + exact match count (~9ms over 50k entries) |
| **Connected UX** | Top bar, search panel, bottom list, all three views and detail inspector share one criteria/index; click a hit to locate, double-click a file to open (configurable: default app / reveal in Explorer / select only); live multi-volume capacity strip |
| **Safe cleanup** | Right-click → cleanup list → risk grading → confirmation → `SHFileOperationW + FOF_ALLOWUNDO` (Recycle Bin); hard protection for system paths, automatic rescan afterward |
| **Governance & dedupe** | Duplicate files via exact **SHA-256 content hashing**, large-file list, temp-file discovery, batch selection of files to keep |
| **Reports & history** | HTML / CSV / JSON / Everything `.efu` export, print-to-PDF; snapshot library, snapshot-to-snapshot diff, trend charts, daily/weekly/monthly scheduled scans |
| **Internationalization** | 10 major languages: English, Simplified Chinese, Traditional Chinese, Japanese, Korean, German, French, Spanish, Portuguese (Brazil), Russian; instant switcher in the top bar, auto-detects system language and persists locally, full UI / report / error localization |

---

## 📸 Screenshots

> **Privacy note:** These captures come from the real DiskScope desktop UI running on fully synthetic, anonymized sample data (`C:\Users\Alex\...`, generic file names). No real user paths, account names, or personal files are shown.

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/treemap.png" alt="DiskScope Treemap view" />
      <br/><b>Treemap</b> — nested folder hierarchy with in-place hover highlight
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/sunburst.png" alt="DiskScope Sunburst view" />
      <br/><b>Sunburst</b> — multi-color radial breakdown by folder and file type
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/search.png" alt="DiskScope Everything-style search" />
      <br/><b>Everything-style search</b> — <code>size:&gt;1gb file:</code> linked to every view
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/report.png" alt="DiskScope Report Center" />
      <br/><b>Report Center</b> — HTML / CSV / JSON export and print-to-PDF
    </td>
  </tr>
</table>

---

## 📦 Direct Download (No Build Needed)

Download from the [v0.0.3 Release](https://github.com/Zheng-Asky/diskscope/releases/tag/v0.0.3) (Windows 10/11 x64):

| Asset | Size | SHA-256 |
|---|---|---|
| [DiskScope.exe](https://github.com/Zheng-Asky/diskscope/releases/download/v0.0.3/DiskScope.exe) (portable) | 10.2 MB | `0664ab959390bb2a0bb73448f75749344692a34deb93fffcc73c0480cebd4941` |
| [DiskScope_0.0.3_x64-setup.exe](https://github.com/Zheng-Asky/diskscope/releases/download/v0.0.3/DiskScope_0.0.3_x64-setup.exe) (NSIS installer) | 2.3 MB | `522fe84351d891a59690a43dd4345ac024797d4f5d2343842e353e54d98a324f` |
| [DiskScope_0.0.3_x64_en-US.msi](https://github.com/Zheng-Asky/diskscope/releases/download/v0.0.3/DiskScope_0.0.3_x64_en-US.msi) (MSI installer) | 3.5 MB | `3cea08969da1feb54516900dba701ae5a73855a345164863d4168d149de2b483` |

Double-click to run — no Rust or Node.js installation required. No UAC prompt on launch; elevation is requested only when you click **Scan**.

---

## 🛠 Build from Source

**Requirements**: Windows 10/11 · Node.js 20+ · Rust (rustup 1.75+) · WebView2 (built into Windows 11)

```bash
# 1. Clone
git clone https://github.com/Zheng-Asky/diskscope.git
cd diskscope/disk-scope

# 2. Install frontend dependencies
npm install

# 3. Dev mode (asInvoker, no UAC on launch)
npm run tauri:dev

# 4. Production build (outputs src-tauri/target/release/diskscope.exe)
npm run tauri:build

# 5. Regression tests (99 search assertions + shared policy / report / HTTP service checks)
npm test
# Optional: verify registered cloud folders / UNC shares (read-only discovery + Rust/Node contracts)
npm run test:sources
# Optional: live cloud folder scan (read-only, no deletions)
DISKSCOPE_VERIFY_CLOUD=1 npm run test:sources
# Optional: live UNC share scan (requires network access)
DISKSCOPE_VERIFY_UNC=1 DISKSCOPE_UNC_TARGET='\\127.0.0.1\C$' npm run test:sources
# Rust engine unit tests (28 tests + 1 ignored Recycle Bin round-trip + 3 opt-in real-device checks)
cd src-tauri && cargo test --lib
```

> Want to try the UI in a browser? Run `npm run dev:server` + `npm run dev` (Node scan prototype; demo mode never deletes real files).  
> Both modes share one React frontend, switching between Tauri `invoke` and Node HTTP in `src/api.ts`.

---

## 🔍 Everything-Style Search Cheat Sheet

```
report 2026             space = AND (both terms in filename)
*.png | *.jpg           | = OR; wildcards match whole filename by default
!*.tmp                  ! = NOT
<report | img> !bak     < > grouping
"Program Files"         quoted phrase
path:docs\              path match; trailing \ scopes to folder + descendants
c:\Users\Alice\Program Files\   absolute folder scope
d:                      drive scope (d:|e:)
!.                      files/folders without an extension
file: / folder:         files only / folders only
size:>10mb              larger than 10 MiB
size:10mb               exactly 10 MiB
size:1mb..10mb          size range (open bounds: size:10mb.. / size:..1mb)
count:20                limit the number of results (AND chains only)
ext:png;jpg / ext:!png  include / exclude extensions
dm:7days / dm:today     modified in last 7 days / today
dm:2days..7days         modified between 2 and 7 days ago
depth:2 / childcount:>10  tree depth / direct child count
parent:c:\windows       direct parent folder
infolder:c:\windows     folder and all descendants
case: / wfn: / nowfn: / ww: / regex:   modifiers
```

The search panel validates syntax live: on error it shows a clear message and stops searching instead of returning misleading results.

---

## 🏗 Architecture

```
┌──────────────────────────────────────────────────────────────┐
│  React 18 + TypeScript + Vite  (disk-scope/src)              │
│  Treemap / BlockView / Sunburst · Search engine · Reporting  │
└──────────────────────────┬───────────────────────────────────┘
                           │ src/api.ts (Tauri invoke / Node HTTP)
┌──────────────────────────▼───────────────────────────────────┐
│  Rust core  (disk-scope/src-tauri/src)                       │
│  engine/mft.rs    NTFS $MFT direct read + USA fixup          │
│  engine/walker.rs standard-privilege recursive fallback      │
│  commands.rs      scan / snapshots / diff / cleanup / hash   │
│  cleanup.rs       Recycle Bin deletion + path whitelist      │
│  policy.rs        shared/policy.json loader (single source)   │
└──────────────────────────────────────────────────────────────┘
                           │ shared/policy.json
        (cleanup protection, scan exclusions, category rules shared by Rust/TS/Node)
```

---

## 🗺 Roadmap

- **v0.0.3 (current)**: three audit rounds of safety hardening and performance optimizations, cleanup parent-coverage fix, prototype-key query/report/locale safety, elevated readiness handshake, parallel scan event subscription, 10-language key & placeholder parity
- **v0.0.2**: installed applications & Windows uninstall handoff, block-style treemap, multi-volume strip, pause/resume, configurable double-click action, EFU/JSON export, mapped network drive recovery, async IPC & event permissions, bottom layout hardening, 10-language UI
- **v0.0.1**: MFT fast scan, three views, Everything-style search, Recycle Bin cleanup, SHA-256 dedupe, report center, snapshots / trends / scheduling
- **v0.1.0**: Drag-and-drop folder scan, keyboard shortcut system, incremental scan acceleration
- **v0.2.0**: Cross-platform scanner backends (macOS / Linux), space-over-time machine, folder rule engine
- **v1.0.0**: Pluggable views & report templates, stable plugin API, complete automated test matrix

---

## 🤝 Build DiskScope With Us

This is **v0.0.3 — still early days**. There is plenty left to shape. Whether you write Rust systems code, craft React UIs, design interfaces, or simply have a "this felt awkward when I used it" note — **you are welcome here** 🌱

### Good First Issues

| Area | Great for | Where to start |
|---|---|---|
| 🌍 i18n | Frontend / translators | Add new locale packs to `src/i18n/` with compile-time key checking |
| 🎨 Visual & UX | UI/UX / CSS | Light theme, view transitions, keyboard navigation & a11y |
| ⚡ Search syntax | Algorithms / TS | Add `dupe:`, `child:`, `attributes:`, fuzzy matching, hit highlighting |
| 🧩 Export formats | Full-stack | JSON / EFU / Markdown report exporters |
| 🛡 Cleanup safety | Rust | Expand critical-path protection rules and risk-grading tests |
| 🧪 Test coverage | QA / testing | Rust engine unit tests & fixture-based integration tests, CI setup |
| 📱 Cross-platform | Rust | Abstract a `Scanner` trait, explore macOS / Linux backends |
| 📖 Docs & showcases | Writers / advocates | Tutorials, troubleshooting guides, demos, translated READMEs |

### Your First PR in Three Steps

```bash
git fork https://github.com/Zheng-Asky/diskscope
git clone https://github.com/<your-username>/diskscope.git
cd diskscope/disk-scope && npm install
git checkout -b feat/your-idea
# edit code → npm test → npm run build
git commit -m "feat: short description"
git push origin feat/your-idea
```

Then open a Pull Request on GitHub. See the [Contributing Guide](./CONTRIBUTING.md) and [Code of Conduct](./CODE_OF_CONDUCT.md).

> 💬 Have an idea but not ready to code? Open an **Issue** with `discussion` or `good first issue` and let's talk.  
> ⭐ If DiskScope is useful to you, a Star is the best encouragement — and helps others find it too.

---

## 📄 License

**[MIT License](./LICENSE)** — free to use, modify and distribute, including commercial use; the only requirement is preserving the copyright notice and license text. By contributing, you agree to license your contribution under MIT.

---

*DiskScope · Every gigabyte accounted for · Built with Rust, Tauri & React.*
