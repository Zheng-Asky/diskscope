<!--
Copyright (c) 2026 Asky Zheng. All rights reserved.
Licensed under the MIT License (see LICENSE).
-->

# 参与 DiskScope 共建

[English](./CONTRIBUTING.en.md) | 中文

感谢你愿意让 DiskScope 变得更好！这份指南帮你从零跑通开发环境、了解代码边界，并顺利提交第一个 PR。

## 1. 开发环境

| 工具 | 版本 | 说明 |
|---|---|---|
| Windows | 10 / 11 | 当前引擎面向 NTFS / Win32 API |
| Node.js | 20+ | 前端与 Vite 构建 |
| Rust | 1.75+（rustup） | Tauri 2 与 MFT 扫描引擎 |
| WebView2 | 系统自带 | Win11 已内置，Win10 需安装 Evergreen Runtime |

国内网络可配置 Rust 镜像：

```bash
export RUSTUP_DIST_SERVER=https://rsproxy.cn
export RUSTUP_UPDATE_ROOT=https://rsproxy.cn/rustup
# ~/.cargo/config.toml 中配置 rsproxy-sparse
```

## 2. 本地运行与验证

```bash
cd disk-scope
npm install
npm run tauri:dev        # 桌面开发模式
npm run test:search      # 检索回归测试（59 项断言）
npm run build            # tsc -b + vite build
npm run tauri:build      # 生产 exe
```

> 只在改前端时可用 `npm run dev:server` + `npm run dev` 走浏览器模式，无需 Rust 工具链。

## 3. 代码结构

```
disk-scope/
├── src/                  React + TypeScript 前端
│   ├── everything-query.ts   Everything 风格查询引擎（词法/语法/谓词）
│   ├── search.ts             索引构建与统一筛选入口
│   ├── api.ts                Tauri invoke / Node HTTP 双模式适配
│   ├── App.tsx               全局状态与模块联动
│   └── components/           三视图、检索、清理、报告、快照等面板
├── src-tauri/src/        Rust 核心
│   ├── engine/mft.rs         NTFS $MFT 直读
│   ├── engine/walker.rs      标准权限递归遍历
│   ├── commands.rs           Tauri commands 契约
│   ├── cleanup.rs            回收站清理 + 路径白名单
│   └── ...
└── tests/search.test.mjs 检索回归测试
```

**重要契约**：`src/types.ts` 中的 `FileNode` / `ScanResult` / `Snapshot` 是前后端数据契约。改动字段须同步更新 Rust `src-tauri/src/models.rs` 与 Node `server/scan-engine.cjs`，并确保旧快照仍可载入。

## 4. 提交与 PR 规范

1. 从 `main` 拉取最新代码，创建语义化分支：`feat/xxx`、`fix/xxx`、`docs/xxx`、`refactor/xxx`。
2. Commit Message 使用 Conventional Commits：`feat: 支持...`、`fix: 修复...`、`docs: 补充...`、`test: 增加...`。
3. 提交前至少跑通：
   ```bash
   npm run test:search && npm run build
   ```
   涉及 Rust 时再跑 `cd src-tauri && cargo build --release`。
4. PR 描述请写明：**动机 / 改动 / 验证方式 / 截图（UI 改动）**，并关联 Issue（如 `Closes #12`）。
5. 保持改动聚焦：一个 PR 解决一个问题；大改动请先开 Issue 讨论方案。

## 5. 安全红线（务必阅读）

DiskScope 涉及真实文件删除，以下规则不可放宽：

- 任何清理入口必须经过风险分级与用户二次确认；
- 桌面版删除必须走 `SHFileOperationW + FOF_ALLOWUNDO`（移入回收站，可还原），**禁止直接永久删除**；
- 不得放宽 `cleanup.rs` 中的系统目录与路径白名单保护；
- 不得把本机真实扫描快照（`server/snapshots/`）、个人路径或凭据提交到仓库（已由 `.gitignore` 排除）。

## 6. 行为准则

尊重每一位贡献者，聚焦技术与事实，不做人身攻击。详见 [社区行为准则](./CODE_OF_CONDUCT.md)。

## 7. 找不到切入点？

先看 [README 中的 Good First Issues 表](./README.md#-一起把-diskscope-做成更好用的开源工具)，或直接开 Issue 打上 `good first issue` / `discussion` 标签， maintainer 会协助你定位。
