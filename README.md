<!--
Copyright (c) 2026 Asky Zheng. All rights reserved.
Licensed under the MIT License (see LICENSE).
-->

# DiskScope · 磁盘空间可视化分析器

[![Version](https://img.shields.io/badge/version-0.0.1-blue.svg)](./CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078D4.svg)](./README.en.md)
[![Stack](https://img.shields.io/badge/stack-Rust%20%2B%20Tauri%202%20%2B%20React-orange.svg)](./disk-scope)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](./CONTRIBUTING.md)

> **中文** | [English](./README.en.md)

盘符又红了，却不知道是谁吃掉了几十 GB？  
**DiskScope 用秒级 MFT 直读 + 一眼看懂的可视化 + Everything 级检索，把空间去向摊开给你看。**

它是一个**完全开源、无广告、无捆绑、可审计**的 Windows 桌面程序：基于 Rust + Tauri 2，直读 NTFS `$MFT` 在秒级完成全盘统计；清理动作**真实移入回收站（可还原）**，并对系统目录做白名单保护。

---

## ✨ 为什么值得关注

| 能力 | DiskScope 0.0.1 |
|---|---|
| **扫描速度** | 管理员权限下直读 NTFS `$MFT`（`FSCTL_GET_NTFS_VOLUME_DATA` + 批量 MFT 记录解析/USA fixup），41 万文件秒级；标准权限自动降级递归遍历，不阻断使用 |
| **权限体验** | 双击启动 **不弹 UAC**；点「扫描」时静默检测，仅在需要时弹一次 UAC 提权并自动继续扫描 |
| **三种视图** | Squarified Treemap 树状图（层次嵌套）、方块图、多色太阳图；悬浮原位高亮，无原生 tooltip 干扰 |
| **检索** | 自研 Everything 风格查询引擎：`空格=AND`、`\|=OR`、`!=NOT`、`< >` 分组、`*.png`、`path:`、`size:>10mb`、`size:10mb`、`dm:7days`、`ext:`、`parent:`、`infolder:`、`regex:`、`!.` 等；预建索引 + 精确计数，5 万条全量检索约 17ms |
| **全链路联动** | 顶栏、检索面板、底部列表、三种视图与详情面板共用同一套条件与索引；点结果定位下钻，双击文件用系统默认程序打开 |
| **安全清理** | 右键加入清理清单 → 风险分级 → 二次确认 → `SHFileOperationW + FOF_ALLOWUNDO` 移入回收站；系统目录硬保护，清理后自动重扫 |
| **治理与去重** | 重复文件（SHA-256 内容哈希精确比对）、大文件清单、临时文件识别，支持批量勾选保留项 |
| **报告与追踪** | HTML / CSV 导出、打印另存 PDF；快照库、快照互比、趋势曲线、按天/周/月定时扫描 |
| **多语言** | 10 种主流语言：简体中文 / 繁體中文 / English / 日本語 / 한국어 / Deutsch / Français / Español / Português (BR) / Русский；顶栏即时切换、跟随系统语言并本地持久化，界面 / 报告 / 提示全量本地化 |

---

## 📦 直接下载（免编译）

从 [v0.0.1 Release](https://github.com/Zheng-Asky/diskscope/releases/tag/v0.0.1) 下载预编译的 [DiskScope.exe](https://github.com/Zheng-Asky/diskscope/releases/download/v0.0.1/DiskScope.exe)（Windows 10/11 x64，约 8.6 MB），双击即可运行，无需安装 Rust 或 Node.js。启动不弹 UAC，点击「扫描」时按需提权。SHA-256：`c0958730f5ae2102f09c5f82ff35a2cf5a31fad49b68b835500faf8f3b665a0f`。

---

## 🛠 从源码构建

**环境要求**：Windows 10/11 · Node.js 20+ · Rust（rustup 1.75+）· 系统自带 WebView2

```bash
# 1. 克隆
git clone https://github.com/Zheng-Asky/diskscope.git
cd diskscope/disk-scope

# 2. 安装前端依赖
npm install

# 3. 开发模式（asInvoker，启动不弹 UAC）
npm run tauri:dev

# 4. 生产构建（生成 src-tauri/target/release/diskscope.exe）
npm run tauri:build

# 5. 运行检索回归测试（59 项断言）
npm run test:search
```

> 想在浏览器里快速体验 UI？可运行 `npm run dev:server` + `npm run dev`（Node 扫描原型，演示模式不删真文件）。  
> 两种模式共用同一套 React 前端，通过 `src/api.ts` 自动切换 Tauri `invoke` / Node HTTP。

---

## 🔍 Everything 风格检索速查

```
report 2026             空格 = AND，文件名同时包含两个词
*.png | *.jpg           | = OR；含通配符默认匹配完整文件名
!*.tmp                  ! = NOT
<report | img> !bak     < > 分组
"Program Files"         引号短语
path:docs\              路径限定；尾随 \ 限定目录及其子路径
c:\Users\Alice\Program Files\   绝对目录限定
d:                      盘符限定（d:|e:）
!.                      无扩展名文件/文件夹
file: / folder:         仅文件 / 仅文件夹
size:>10mb              大于 10 MiB
size:10mb               精确等于 10 MiB
size:1mb..10mb          区间
ext:png;jpg             多扩展名
dm:7days / dm:today     最近 7 天 / 今天修改
parent:c:\windows       直接父目录
infolder:c:\windows     该目录及所有子目录
case: / wfn: / nowfn: / ww: / regex:   修饰符
```

检索面板会实时校验语法，出错时明确提示并停止检索，不会返回误导性结果。

---

## 🏗 架构一览

```
┌──────────────────────────────────────────────────────────────┐
│  React 18 + TypeScript + Vite  (disk-scope/src)              │
│  Treemap / BlockView / Sunburst · Everything 查询引擎 · 报告  │
└──────────────────────────┬───────────────────────────────────┘
                           │ src/api.ts（Tauri invoke / Node HTTP 双模）
┌──────────────────────────▼───────────────────────────────────┐
│  Rust 核心  (disk-scope/src-tauri/src)                       │
│  engine/mft.rs   NTFS $MFT 直读 + USA fixup                  │
│  engine/walker.rs  标准权限降级递归遍历                       │
│  commands.rs     扫描 / 快照 / 比对 / 清理 / 哈希 / 定时       │
│  cleanup.rs      回收站删除 + 路径白名单与风险分级            │
└──────────────────────────────────────────────────────────────┘
```

设计调研与竞品对比见 [磁盘可视化管理工具-调研与设计方案.md](./磁盘可视化管理工具-调研与设计方案.md)。

---

## 🗺 路线图

- **v0.0.1（当前）**：MFT 秒扫、三视图、Everything 检索、回收站清理、SHA-256 去重、报告中心、快照/趋势/定时
- **v0.1.0**：拖拽目录扫描、结果导出 EFU/JSON、多语言界面（i18n）、快捷键体系、暗/亮主题
- **v0.2.0**：跨平台（macOS / Linux）扫描后端、空间占用时间机器、文件夹规则引擎
- **v1.0.0**：插件化视图与报告模板、稳定的插件 API、完整自动化测试矩阵

---

## 🤝 一起把 DiskScope 做成更好用的开源工具

这是 **0.0.1 第一版**，还有大量值得打磨的地方。无论你是 Rust 系统编程高手、React 前端玩家、UI/UX 设计师，还是只想提一个「我实际用起来别扭」的反馈——**都欢迎加入共建** 🌱

### 特别适合上手的 Good First Issues

| 方向 | 适合谁 | 建议切入 |
|---|---|---|
| 🌍 国际化 | 前端 / 翻译爱好者 | 抽取界面文案，补 `zh-CN` / `en` / `zh-TW` 语言包 |
| 🎨 视觉与交互 | UI/UX / CSS | 亮色主题、视图过渡动画、键盘导航与无障碍 |
| ⚡ 检索语法 | 算法 / TS | 补 `dupe:`、`child:`、`attributes:`、模糊匹配与高亮命中片段 |
| 🧩 导出格式 | 全栈 | 支持 JSON / EFU / Markdown 报告导出 |
| 🛡 清理安全 | Rust | 扩充系统关键路径保护规则与风险分级测试 |
| 🧪 测试体系 | 测试 / QA | 为 Rust 引擎补单测与真实目录集成测试，接入 CI |
| 📱 跨平台 | Rust | 抽象 `Scanner` trait，探索 macOS / Linux 后端 |
| 📖 文档与案例 | 写作 / 布道 | 补全使用教程、排查手册、录屏与多语言 README |

### 三步提交你的第一个 PR

```bash
git fork https://github.com/Zheng-Asky/diskscope
git clone https://github.com/<你的用户名>/diskscope.git
cd diskscope/disk-scope && npm install
git checkout -b feat/your-idea
# 改代码 → npm run test:search → npm run build
git commit -m "feat: 简短描述"
git push origin feat/your-idea
```

然后到 GitHub 发起 Pull Request。详见 [贡献指南（中文）](./CONTRIBUTING.md) · [Contributing Guide (English)](./CONTRIBUTING.en.md) · [社区行为准则](./CODE_OF_CONDUCT.md)。

> 💬 有想法但还没动手？直接开一个 **Issue**，打上 `discussion` 或 `good first issue` 标签，我们一起聊。  
> ⭐ 如果你觉得 DiskScope 有用，点个 Star 就是最大的鼓励，也帮更多人发现它。

---

## 📄 开源协议

本项目采用 **[MIT License](./LICENSE)** —— 可自由使用、修改、分发，包括商业用途；唯一要求是保留版权声明与许可文本。贡献者提交代码即视为同意以 MIT 协议授权其贡献。

---

*DiskScope · 让每一 GB 都有迹可循 · Built with Rust, Tauri & React.*
