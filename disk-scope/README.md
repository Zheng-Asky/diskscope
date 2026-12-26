<!--
Copyright (c) 2026 Asky Zheng. All rights reserved.
Licensed under the MIT License (see LICENSE).
-->

# DiskScope 应用源码（v0.0.1）

> 项目总览、特性、共建邀约与协议见仓库根目录：[README.md（中文）](../README.md) · [README.en.md](../README.en.md)

本目录是 DiskScope 的**应用工程**：React 18 + TypeScript + Vite 前端，Tauri 2 / Rust 引擎，另保留 Node + Electron 原型用于浏览器快速调试。两版共用 `src/` 下的同一套前端，通过 `src/api.ts` 自动切换 Tauri `invoke` 与 Node HTTP。

## 常用命令

```bash
npm install
npm run tauri:dev        # Tauri 桌面开发（启动不弹 UAC）
npm run tauri:build      # 生产 exe → src-tauri/target/release/diskscope.exe
npm run test:search      # Everything 检索回归测试（59 项断言）
npm run build            # tsc -b && vite build
npm run dev:server       # Node 扫描服务（浏览器模式终端 1）
npm run dev              # Vite 前端（浏览器模式终端 2，http://127.0.0.1:5173）
npm run electron         # Electron 桌面壳（原型，需先启动 Vite）
```

> 若终端环境注入了 `ELECTRON_RUN_AS_NODE=1`，运行 Electron 原型时需先清除该变量：
> `env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS ./node_modules/electron/dist/electron.exe .`

## 目录结构

```
src/                     React 前端
├── everything-query.ts  Everything 风格查询引擎
├── search.ts            索引构建与统一筛选入口
├── api.ts               Tauri / Node 双模式 API 适配
├── types.ts             前后端共享数据契约
├── App.tsx              全局状态与联动
└── components/          三视图、检索、清理、报告、快照等面板
src-tauri/src/           Rust 核心（MFT 直读、降级遍历、清理、哈希、报告、定时）
server/                  Node 扫描原型与本地快照（snapshots/ 已 gitignore）
electron/                Electron 桌面壳原型
tests/                   检索回归测试
```

详细开发规范与安全红线见 [CONTRIBUTING.md](../CONTRIBUTING.md)。
