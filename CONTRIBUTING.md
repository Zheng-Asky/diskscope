<!--
Copyright (c) 2026 Asky Zheng. All rights reserved.
Licensed under the MIT License (see LICENSE).
-->

# Contributing to DiskScope

Thanks for helping make DiskScope better! This guide gets your dev environment running, explains the key boundaries, and helps you land your first PR.

## 1. Development Environment

| Tool | Version | Notes |
|---|---|---|
| Windows | 10 / 11 | Engine targets NTFS / Win32 APIs |
| Node.js | 20+ | Frontend & Vite build |
| Rust | 1.75+ (rustup) | Tauri 2 & MFT scanning engine |
| WebView2 | Built-in | Included in Windows 11; install Evergreen Runtime on Win10 |

If you are behind a network that needs a Rust mirror:

```bash
export RUSTUP_DIST_SERVER=https://rsproxy.cn
export RUSTUP_UPDATE_ROOT=https://rsproxy.cn/rustup
# Configure rsproxy-sparse in ~/.cargo/config.toml
```

## 2. Run & Verify Locally

```bash
cd disk-scope
npm install
npm run tauri:dev        # desktop dev mode
npm test                 # search + shared policy + local HTTP service E2E tests
npm run build            # tsc -b + vite build
npm run tauri:build      # production exe
```

> Frontend-only work? Use `npm run dev:server` + `npm run dev` for browser mode — no Rust toolchain needed.

## 3. Code Layout

```
disk-scope/
├── src/                  React + TypeScript frontend
│   ├── everything-query.ts   Everything-style query engine (lexer/parser/predicates)
│   ├── search.ts             index building & unified criteria compilation
│   ├── api.ts                Tauri invoke / Node HTTP adapter
│   ├── App.tsx               global state & module coordination
│   └── components/           three visualizations, search, cleanup, reports, snapshots
├── src-tauri/src/        Rust core
│   ├── engine/mft.rs         NTFS $MFT direct read
│   ├── engine/walker.rs      standard-privilege recursive fallback
│   ├── commands.rs           Tauri command contract
│   ├── cleanup.rs            Recycle Bin cleanup + path whitelist
│   ├── policy.rs             shared/policy.json loader
│   └── ...
├── shared/policy.json    single source of truth for protection, exclusions & categories
└── tests/                search + shared-policy regression tests
```

**Important contract**: `FileNode` / `ScanResult` / `Snapshot` in `src/types.ts` are shared between frontend and backends. Changing a field requires updating Rust `src-tauri/src/models.rs` and Node `server/scan-engine.cjs`, while keeping existing snapshots loadable.

## 4. Commit & PR Guidelines

1. Branch off `main` with a semantic name: `feat/...`, `fix/...`, `docs/...`, `refactor/...`.
2. Use Conventional Commits: `feat: ...`, `fix: ...`, `docs: ...`, `test: ...`.
3. Before opening a PR, verify:
   ```bash
   npm test && npm run build
   ```
   For Rust changes also run `cd src-tauri && cargo build --release`.
4. In the PR description include: **motivation / changes / how to verify / screenshots (for UI changes)** and reference related issues (`Closes #12`).
5. Keep PRs focused: one issue per PR. Discuss larger designs in an Issue first.

## 5. Safety Rules (Read Carefully)

DiskScope deletes real files. These rules are non-negotiable:

- Every cleanup path must go through risk grading and explicit user confirmation;
- Desktop cleanup **must** use `SHFileOperationW + FOF_ALLOWUNDO` (Recycle Bin, recoverable) — never permanent deletion;
- Never relax the system-directory or path whitelist protections in `cleanup.rs`;
- Never commit local scan snapshots (`server/snapshots/`), personal paths, or credentials (excluded by `.gitignore`).

## 6. Code of Conduct

Be respectful, technical, and constructive. See [Code of Conduct](./CODE_OF_CONDUCT.md).

## 7. Where to Start

Check the [Good First Issues table in the README](./README.md#-build-diskscope-with-us), or open an Issue labeled `good first issue` / `discussion` — maintainers will help you get oriented.
