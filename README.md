<a id="top"></a>

<div align="center">

# RepoSwell · 仓潮

**本地优先的 GitHub / Gitee 项目研究桌面应用**<br>
*A local-first desktop research workspace for GitHub and Gitee projects*

[![Latest release](https://img.shields.io/github/v/release/alanhaskey/reposwell?label=release&style=flat-square)](https://github.com/alanhaskey/reposwell/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
![Platforms: Windows, Linux, macOS](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-6f42c1?style=flat-square)

[简体中文](#zh) · [English](#en) · [下载最新版本](https://github.com/alanhaskey/reposwell/releases/latest)

</div>

---

<a id="zh"></a>

## 简体中文

### 项目简介

**RepoSwell（仓潮）** 是一个本地优先、中文优先的跨平台桌面研究工具，帮助你搜索、阅读并判断 GitHub 和 Gitee 上的开源项目。它不只是把 README 翻译成中文：搜索、候选核验、README 与源码阅读、发布记录和带引用的「问项目」都在同一个工作区里，让你更快回答：**这个项目能不能解决我的问题？**

应用使用 Tauri 2 + Rust 构建，界面运行在内嵌 WebView 中，不依赖本地服务或 Node 运行时。项目资料、问项目对话和统计保存在本机 SQLite，Token 与模型密钥保存在系统凭据存储；研究功能可以使用内建模型，也可以显式选择本机只读的 DSH / Codex 引擎。

### 核心能力

- **搜索与发现** — 用中文描述需求，在 GitHub（默认）或 Gitee 中检索；支持语义搜索（需配置模型，未配置时回退关键词）、发现 / 趋势 / 懂我，以及基于 README 原文线索的候选核验、许可证与活跃度筛选。
- **阅读与理解** — 多页签打开项目，浏览 README 与源码文件、切换任意分支；查看创建时间、最近推送、只读 Issues 与发布记录；支持模型翻译与双语对照、模型解读、版本摘要和 PDF 导出。
- **只读 Issues** — 项目页在「文件」和「发布」之间新增「问题」页签，显示 GitHub / Gitee 公开 Issues（不含 Pull Request），支持开放/已关闭筛选、分页、展开 Markdown 正文，并可在问题工具栏将标题与展开问题的正文「译成中文」或切换「双语对照」；不提供评论、编辑、关闭或新建等写操作。
- **新手引导** — 首次启动且尚未配置模型、Token 或资料库时自动打开引导，按步骤完成模型连接（可先验证 API Key）、搜索与阅读、可选 GitHub Token 及本机引擎；之后可从设置页的「新手引导」按钮或「发现 → 新手引导」重新打开。
- **问项目** — 针对当前仓库、分支和提交提问，回答带文件与行号引用并可在原文定位；支持划词提问、多轮追问与本机会话保存。可使用内建模型，或显式选择本机 DSH / Codex 只读引擎（不随应用分发；支持自动检测与一键安装到应用数据目录，DSH 仍需配置模型，Codex 仍需自己的登录）。
- **克隆、收藏与追踪** — 通过系统 Git 克隆公开仓库；本地收藏、同步 GitHub 标星；关注项目新版本、归档与代码推送，经消息中心和系统通知提醒；作者页可浏览同一作者的其他公开仓库。
- **本地优先与隐私** — 没有账号系统和遥测服务器。项目资料、对话、收藏、历史与统计都保存在本机；凭据只保存在系统凭据存储中并只发送给对应平台；本机统计可暂停或清空。
- **可信更新** — 每次启动默认自动检查一次最新正式版（仅检查并提示，不自动下载）；也可在「设置 → 软件更新」中手动复查，下载匹配当前平台的安装包，并按同一 Release 的 `SHA256SUMS.txt` 校验后交给系统安装程序；不会后台定时检查、静默安装或自动退出。
- **跨平台** — 同一套工作区覆盖 Windows、Linux 与 macOS（Apple Silicon + Intel 通用包）。Gitee 暂不接入账号标星、归档提醒、趋势与个性化推荐，这些能力以 GitHub 为主。

### 平台支持

| 平台 | 安装包 | 说明 |
| --- | --- | --- |
| Windows 10/11 x64 | NSIS `.exe`（不提供 MSI） | 需要 WebView2；安装包未做代码签名 |
| Linux x64 | `.deb` / `.AppImage` | Ubuntu 22.04 基线构建；AppImage 需要 FUSE；托盘、通知与 Secret Service 取决于桌面环境 |
| macOS 12+ | 通用 `.dmg` / `.zip` | Apple Silicon + Intel；ad-hoc 签名、未公证 |

### 下载与安装

1. 从 [GitHub Releases](https://github.com/alanhaskey/reposwell/releases) 获取最新正式版（当前为 1.4.2，见 [1.4.2 发布说明](docs/releases/v1.4.2.md)）。`main` 分支可能包含尚未发布的改动，安装请以 Releases 中的资产为准。
2. 使用同一 Release 的 `SHA256SUMS.txt` 核对下载文件的 SHA-256：

   ```sh
   # macOS
   shasum -a 256 RepoSwell-<版本>-macOS-universal.dmg
   # Linux
   sha256sum RepoSwell-<版本>-linux-x64.deb
   ```

   ```powershell
   # Windows PowerShell
   Get-FileHash .\RepoSwell-<版本>-windows-x64-setup.exe -Algorithm SHA256
   ```

3. 安装：Windows 运行 NSIS 安装程序；Linux 安装 `.deb` 或直接运行 `.AppImage`；macOS 打开 DMG 并将 `RepoSwell.app` 拖入「应用程序」。
4. **未签名提示**：Windows 安装包未进行代码签名，SmartScreen 或 Windows 11 智能应用控制可能提示；macOS 包为 ad-hoc 签名且未公证，Gatekeeper 可能要求到「系统设置 → 隐私与安全性」允许打开。请先核对校验和并阅读对应发布说明。
5. **升级**：如果你仍在使用 1.0.0，需先手动安装 1.1.0 或更新版本一次；此后可在「设置 → 软件更新」中检查并下载更新包。安装前请先退出 RepoSwell，由系统安装界面完成升级。

### 软件更新（1.1.0 起）

- 每次启动会在界面就绪后请求一次 GitHub 官方仓库 `alanhaskey/reposwell` 的最新正式 Release（强制刷新，这次检查不阻塞界面，失败不弹窗）；打开「设置 → 软件更新」页签可复用 6 小时内的结果，也可点击「检查更新」立即强制复查。发现新版本时会显示轻提示，并在设置入口显示标记；不会自动下载，也不会在后台定时轮询。
- 只比较正式 Release 的语义化版本号（semver）；草稿与 prerelease 不参与。按平台选择匹配的安装包，无匹配资产时引导至 Release 页面。
- 下载前必须读取同一 Release 的 `SHA256SUMS.txt`，要求当前资产的 SHA-256 唯一且格式正确；GitHub 资产元数据带 `digest` 时也须一致。缺失、冲突或格式异常都会拒绝下载。
- 下载进度同时显示在更新页签与任务中心，可取消；更新包保存在应用数据目录 `updates/<版本>/`，成功下载后会清理旧版本目录。打开前会再次校验版本、路径、大小与 SHA-256，不一致会删除文件并要求重新下载。
- 更新包只从官方 GitHub Release 下载。检查默认匿名；仅当匿名被限流（403/429）且已保存 GitHub Token 时重试一次，Token 只发送给 GitHub API。Linux AppImage 更新会直接启动 `updates/<版本>/` 中的新文件，不会替换原有 AppImage；更多平台细节见[使用指南](desktop/README.md)。

### 隐私与安全

- **本机数据**：SQLite 数据与备份、工作区、收藏、问项目对话和本机聚合统计都保存在应用数据目录；不存在 RepoSwell 的账号系统或遥测服务器。
- **凭据**：GitHub / Gitee Token 与模型 API Key 存在系统凭据存储（macOS 钥匙串、Windows 凭据管理器、Linux Secret Service），分别只发送给对应服务；界面不会回显完整密钥。保存前可点「验证连接」或「验证 API Key」；模型验证会发送一条 `max_tokens: 8` 的最小测试请求并消耗极少量额度，验证结果不保存。
- **模型调用**：使用内建模型时，问题、最近至多 6 轮对话、选区、候选路径与按需截取的公开源码会发送到你配置的模型接口；请勿输入密钥或私密信息。可选 DSH / Codex 引擎只在你显式启用后运行，不随应用分发。
- **只读研究**：浏览和「问项目」不会运行仓库代码或修改本地文件；克隆是独立的显式操作，使用系统 Git。引用可以核对原文，但不保证推理正确。
- **本机统计**：默认只记录本机聚合次数与耗时，可按需暂停或清空，不会上传；问项目对话不会写入使用统计。

### 从源码开始

构建需要 Rust stable、Node.js（仅用于安装 Tauri CLI）与相应平台依赖；应用本身没有前端构建步骤，也不依赖 Node 运行时。

```sh
cd desktop
cargo test --manifest-path src-tauri/Cargo.toml --release --locked
```

- 三平台构建依赖、UI 回归（Playwright）与发版流程见[构建与测试](desktop/BUILD.md)。
- 代码结构：
  - `desktop/src-tauri/` — Rust 后端、SQLite 存储、平台适配、测试与打包配置
  - `desktop/ui/` — 内嵌 WebView 的静态界面（原生 HTML / CSS / ES Modules）
  - `desktop/test/` — 模拟 IPC 的 UI 回归与平台测试
  - `docs/` — [设计说明](docs/design.md)与发布说明
- 欢迎提交 Issue 或 Pull Request；提交前请按 [BUILD.md](desktop/BUILD.md) 运行相关测试，并说明平台与验证结果。

### 文档

| 文档 | 内容 |
| --- | --- |
| [使用指南](desktop/README.md)（中文） | 全部功能、平台差异、数据与隐私、安装与更新 |
| [构建与测试](desktop/BUILD.md)（中文） | 三平台本地/CI 构建、回归测试、签名限制与发布流程 |
| [设计说明](docs/design.md)（中文） | 当前产品边界、数据流与降级行为 |
| [更新记录](desktop/CHANGELOG.md) | 版本变化 |
| [1.4.2 发布说明](docs/releases/v1.4.2.md) | 当前版本：只读 Issues、工具栏翻译、统一环形 loading 与关闭窗口保持运行 |
| [1.3.0 发布说明](docs/releases/v1.3.0.md) | 新手引导、API Key 验证、本机引擎一键安装与启动更新检查（历史） |
| [1.2.1 发布说明](docs/releases/v1.2.1.md) | 分页、文件与 Windows 标题栏改进（历史） |
| [1.1.0 发布说明](docs/releases/v1.1.0.md) | 软件更新、安装与校验说明（历史） |
| [1.0.0 发布说明](docs/releases/v1.0.0.md) | 首个多平台版本（历史） |

> 详细文档目前以中文为主；本 README 的英文部分提供完整概览。

### 许可证

除另有说明外，本仓库源代码采用 [MIT License](LICENSE) 授权，版权归 [alanhaskey](https://github.com/alanhaskey) 所有（Copyright (c) 2026 alanhaskey）。

第三方组件保留各自许可：Lucide 图标（ISC，见 [LUCIDE-LICENSE.txt](desktop/ui/LUCIDE-LICENSE.txt)）、markdown-it（MIT，见 [MARKDOWN-IT-LICENSE.txt](desktop/ui/MARKDOWN-IT-LICENSE.txt)），以及 Rust 依赖（见 `Cargo.lock` 与各 crate）。详见 [LICENSE](LICENSE)。

[回到顶部](#top) · [English](#en)

---

<a id="en"></a>

## English

### About

**RepoSwell (仓潮)** is a local-first desktop research workspace for GitHub and Gitee projects, built for Chinese-speaking readers (the app UI is in Chinese). It goes beyond translating a README: search, verified candidate checks, README and source reading, release notes, and grounded Q&A with citations live in one native workspace, so you can decide faster whether a project actually solves your problem.

The app is built with Tauri 2 and Rust and runs its UI in an embedded WebView, with no local server or Node runtime. Project data, conversations, and aggregate usage statistics stay in local SQLite; platform tokens and model API keys live in your operating system's credential store. Research features can use the built-in model provider or an explicitly enabled local DSH / Codex engine.

### Highlights

- **Search & discovery** — Describe what you need in Chinese and search GitHub (default) or Gitee. Semantic search works when a model is configured and falls back to keyword search otherwise; Discovery includes Trending and For You, alongside README-evidence candidate verification and license/activity filters.
- **Reading & understanding** — Open projects in tabs, read READMEs and source files, and switch branches; inspect creation dates, latest pushes, read-only Issues, and releases. Includes optional Chinese translation with a bilingual view, model-generated insights, release summaries, and PDF export.
- **Read-only Issues** — The project page adds an Issues tab between Files and Releases, showing public GitHub / Gitee issues (pull requests excluded) with open/closed filtering, pagination, expandable Markdown bodies, and one-click Chinese translation or a bilingual view for issue titles and expanded bodies from the Issues toolbar; there are no comment, edit, close, or create actions.
- **Guided onboarding** — On first launch, with no model key, tokens, or library yet, a step-by-step guide covers model setup (with API key verification), search and reading, the optional GitHub token, and local engines. Reopen it from the Guide button in Settings or Discover → Guide.
- **Ask the project** — Ask about the current repository, branch, and commit; answers cite files and line ranges and can be checked against the original source. Selection-based questions, multi-turn threads, and locally saved conversations are supported. Use the built-in model or explicitly choose a local read-only DSH / Codex engine (not bundled; auto-detected, with optional one-click installation into app data—DSH still needs your model, Codex still needs its own login).
- **Clone, collect & track** — Clone public repositories with system Git; keep local collections and sync GitHub stars; watch releases, archive status, and pushes with an inbox and system notifications; browse an author's other public repositories.
- **Local-first & private** — No RepoSwell account or telemetry server. Project data, conversations, collections, history, and stats remain on your machine; credentials live in the OS credential store and are sent only to the relevant service; local statistics can be paused or cleared.
- **Verified updates** — Each launch checks once for the latest stable release by default (check and notify only). You can also re-check in Settings → Software Updates, download the package that matches your platform, verify it against the release's `SHA256SUMS.txt`, then hand it to the system installer. No background polling, silent installs, or forced exits.
- **Cross-platform** — One workspace for Windows, Linux, and macOS (universal Apple Silicon + Intel build). Gitee does not currently include account stars, archive alerts, trending, or personalized recommendations; those remain GitHub-focused.

### Platforms

| Platform | Package | Notes |
| --- | --- | --- |
| Windows 10/11 x64 | NSIS `.exe` (no MSI) | Requires WebView2; installer is not code-signed |
| Linux x64 | `.deb` / `.AppImage` | Built on Ubuntu 22.04; AppImage requires FUSE; tray, notifications, and Secret Service depend on the desktop environment |
| macOS 12+ | Universal `.dmg` / `.zip` | Apple Silicon + Intel; ad-hoc signed, not notarized |

### Download & installation

1. Get the latest stable release from [GitHub Releases](https://github.com/alanhaskey/reposwell/releases) (currently 1.4.2; see the [v1.4.2 release notes](docs/releases/v1.4.2.md)). `main` may contain unreleased changes; install from Releases.
2. Compare the package's SHA-256 with `SHA256SUMS.txt` from the same release:

   ```sh
   # macOS
   shasum -a 256 RepoSwell-<version>-macOS-universal.dmg
   # Linux
   sha256sum RepoSwell-<version>-linux-x64.deb
   ```

   ```powershell
   # Windows PowerShell
   Get-FileHash .\RepoSwell-<version>-windows-x64-setup.exe -Algorithm SHA256
   ```

3. Install: run the NSIS installer on Windows; install the `.deb` or run the `.AppImage` on Linux; open the DMG and drag `RepoSwell.app` into Applications on macOS.
4. **Unsigned builds:** Windows packages are not code-signed, so SmartScreen or Windows 11 Smart App Control may warn or block them. macOS builds are ad-hoc signed and not notarized, so Gatekeeper may ask you to allow the app in System Settings → Privacy & Security. Check the checksum and read the matching release notes first.
5. **Upgrading:** If you are on 1.0.0, manually install 1.1.0 or newer once (1.0.0 has no in-app updater). After that, use Settings → Software Updates to check for and download updates. Quit RepoSwell before running the package and finish the upgrade in the system installer.

### Software updates (since 1.1.0)

- Once per launch, after the UI is ready, the app checks `alanhaskey/reposwell`'s latest stable GitHub Release (a forced, non-blocking check; failures are silent). Opening Settings → Software Updates reuses the result for up to 6 hours, and Check for updates forces another check. A newer version shows a brief notice and a marker on the Settings entry; nothing is downloaded automatically, and there are no background periodic checks.
- Versions are compared using semantic versioning (semver); drafts and prereleases are ignored. The app selects a matching package for your platform and links to the release page when none is available.
- Before downloading, the app requires `SHA256SUMS.txt` from the same release and a single well-formed SHA-256 for your asset; if GitHub also reports a `digest`, it must match. Missing, conflicting, or malformed entries fail closed.
- Download progress appears in both the Software Updates tab and Task Center; downloads can be cancelled. Packages are stored under `updates/<version>/` in the app data directory, and older version directories are cleaned up after a successful download. Before opening, version, path, size, and SHA-256 are checked again; mismatches remove the file and ask you to download again.
- Packages come only from the official GitHub Release. Checks are anonymous; only after an anonymous rate limit (403/429) and if you have a saved GitHub token is the request retried once, and the token goes only to the GitHub API. On Linux, an AppImage update launches the new file directly from `updates/<version>/` and does not replace your existing AppImage; see the [user guide](desktop/README.md) for platform details.

### Privacy & security

- **Local data** — SQLite data and backups, workspace state, collections, conversations, and aggregate statistics live in the app data directory. There is no RepoSwell account or telemetry server.
- **Credentials** — GitHub / Gitee tokens and model API keys are stored in the OS credential store (macOS Keychain, Windows Credential Manager, Linux Secret Service) and sent only to the corresponding service; full secrets are not echoed back in the UI. Tokens and model keys can be verified before saving; model verification sends one minimal `max_tokens: 8` request (consuming a tiny amount of quota) and does not persist the result.
- **Model calls** — With the built-in model, your question, up to the last 6 conversation turns, selections, candidate paths, and selected public source excerpts are sent to the model endpoint you configured. Do not enter secrets or private information. Optional DSH / Codex engines run only when you explicitly enable them and are not bundled.
- **Read-only research** — Browsing and Ask the project never execute repository code or modify local files. Cloning is a separate, explicit action performed by system Git. Citations can be checked against the source, but model reasoning is not guaranteed to be correct.
- **Local statistics** — Aggregate counts and timings stay on your machine, can be paused or cleared, and are never uploaded; Ask the project conversations are not written to usage statistics.

### Development

Building requires Rust stable, Node.js (only to install the Tauri CLI), and platform build dependencies. The app has no frontend build step and does not require a Node runtime.

```sh
cd desktop
cargo test --manifest-path src-tauri/Cargo.toml --release --locked
```

- See [Build & test](desktop/BUILD.md) for platform prerequisites, UI regressions (Playwright), release builds, and publishing.
- Layout:
  - `desktop/src-tauri/` — Rust backend, SQLite storage, platform adapters, tests, and bundle config
  - `desktop/ui/` — static UI embedded in the WebView (HTML / CSS / ES modules)
  - `desktop/test/` — UI regressions and platform tests with mocked IPC
  - `docs/` — [design notes](docs/design.md) and release notes
- Issues and pull requests are welcome; please run the relevant checks in [BUILD.md](desktop/BUILD.md) and mention your platform and test results.

### Documentation

Detailed guides are currently written in Chinese; this README is the English overview.

| Document | Contents |
| --- | --- |
| [User guide](desktop/README.md) (Chinese) | Features, platform differences, data & privacy, install & updates |
| [Build & test](desktop/BUILD.md) (Chinese) | Local/CI builds, tests, signing limits, and release process |
| [Design notes](docs/design.md) (Chinese) | Product boundaries, data flow, and fallbacks |
| [Changelog](desktop/CHANGELOG.md) | Version history |
| [v1.4.2 release notes](docs/releases/v1.4.2.md) | Current release: read-only Issues, toolbar translation, unified ring loading, and keep-running on close |
| [v1.3.0 release notes](docs/releases/v1.3.0.md) | Onboarding, API key validation, engine setup, and startup update check (historical) |
| [v1.2.1 release notes](docs/releases/v1.2.1.md) | Paging, files, and Windows title bar (historical) |
| [v1.1.0 release notes](docs/releases/v1.1.0.md) | Software updates, installation, and verification (historical) |
| [v1.0.0 release notes](docs/releases/v1.0.0.md) | First multi-platform release (historical) |

### License

Unless otherwise noted, the source code in this repository is licensed under the [MIT License](LICENSE), Copyright (c) 2026 alanhaskey.

Third-party components keep their own licenses: Lucide icons (ISC; see [LUCIDE-LICENSE.txt](desktop/ui/LUCIDE-LICENSE.txt)), markdown-it (MIT; see [MARKDOWN-IT-LICENSE.txt](desktop/ui/MARKDOWN-IT-LICENSE.txt)), and the Rust dependencies listed in `Cargo.lock` and each crate. See [LICENSE](LICENSE) for the full text.

[Back to top](#top) · [简体中文](#zh)
