<!--
Copyright (c) 2026 Asky Zheng. All rights reserved.
Licensed under the MIT License (see LICENSE).
-->

# DiskScope Application Sources (v0.0.1)

> Project overview, features, contribution invitation, and license are in the repository root: [README.md](../README.md)

This directory holds the **application project**: React 18 + TypeScript + Vite frontend, Tauri 2 / Rust engine, plus a Node + Electron prototype for quick browser debugging. Both editions share the same frontend under `src/`, with `src/api.ts` switching automatically between Tauri `invoke` and Node HTTP.

## Common Commands

```bash
npm install
npm run tauri:dev        # Tauri desktop dev (no UAC on launch)
npm run tauri:build      # production exe -> src-tauri/target/release/diskscope.exe
npm test                 # search (91 assertions) + shared policy / risk / report tests
npm run build            # tsc -b && vite build
npm run dev:server       # Node scan service (browser mode, terminal 1)
npm run dev              # Vite frontend (browser mode, terminal 2, http://127.0.0.1:5173)
npm run electron         # Electron desktop shell prototype (requires Vite running)
```

> If the terminal environment injects `ELECTRON_RUN_AS_NODE=1`, clear that variable before launching the Electron prototype:
> `env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS ./node_modules/electron/dist/electron.exe .`

## Directory Layout

```
src/                     React frontend
├── everything-query.ts  Everything-style query engine
├── search.ts            index building and unified filtering entry point
├── api.ts               Tauri / Node dual-mode API adapter
├── types.ts             shared data contract between frontend and engines
├── App.tsx              global state and module coordination
└── components/          three views, search, cleanup, reports, snapshots, etc.
src-tauri/src/           Rust core (MFT direct read, fallback traversal, cleanup, hash, report, schedule)
shared/policy.json       Single source of truth for cleanup protection, exclusions & categories
server/                  Node scan prototype and local snapshots (snapshots/ is gitignored)
electron/                Electron desktop shell prototype
tests/                   search regression tests
```

See [CONTRIBUTING.md](../CONTRIBUTING.md) for development rules and cleanup safety invariants.
