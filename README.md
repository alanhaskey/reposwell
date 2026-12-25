# RepoSwell · 仓潮

RepoSwell 是一个本地优先的 Windows / Linux / macOS 桌面应用（macOS 同时支持 Apple Silicon 与 Intel）：用中文描述需求，搜索 GitHub 和 Gitee，打开项目阅读 README、追问源码、比较候选并追踪更新。本仓库只维护桌面端，后续功能、修复与文档都以桌面端为唯一入口。

- **当前版本 1.1.0**：Windows 首发、三平台资产；在 1.0.0 多平台版基础上新增「设置 → 软件更新」页签内检查、下载与校验更新包。`release/v1.1.0-windows`、`release/v1.1.0-linux`、`release/v1.1.0-macos` 分支依次构建、验收后追加到同一 draft GitHub Release，最后由维护者人工发布（`gh release edit v1.1.0 --draft=false`）；已公开发布且 6 个预期资产齐全时，tag 触发的 `prepare` 会跳过重复重建。tag 直接触发三平台构建/自动发布仅用于未来三平台同时发布的版本。
- **GitHub 仓库**：<https://github.com/alanhaskey/reposwell>；发布与下载见 <https://github.com/alanhaskey/reposwell/releases>。1.1.0 的资产、安装、软件内更新与校验说明见 [1.1.0 发布说明](docs/releases/v1.1.0.md)；1.0.0 发布说明保留在 [1.0.0 发布说明](docs/releases/v1.0.0.md)。
- **软件更新**：1.1.0 起可在「设置 → 软件更新」页签手动检查 GitHub 官方仓库的最新正式版、下载并打开安装包；不会后台自动检查、不会自动安装、不会自动退出 RepoSwell。更新包同样未使用发行证书签名，macOS 未公证；1.0.0 用户需手动下载 1.1.0 安装包一次。
- **签名提示**：1.1.0 的 Windows 安装包未进行代码签名，macOS 包为 ad-hoc 签名且未公证；安装前请核对 SHA-256 并阅读发布说明。
- **更新与网络访问**：检查更新匿名请求 GitHub 公开 Releases API，仅访问 `alanhaskey/reposwell`；下载只取同一官方 Release 的资产与 `SHA256SUMS.txt`，不会上传用户数据；匿名检查被限流（403/429）时，只有在已保存 GitHub Token 时才重试一次，且只发往 GitHub API。
- **许可证**：仓库当前没有 `LICENSE` 文件；在明确授权前，不要假定可以复制、修改或再分发本仓库代码。

| 文档 | 内容 |
| --- | --- |
| [使用指南](desktop/README.md) | 功能、平台差异、数据与隐私边界、安装与更新 |
| [构建与测试](desktop/BUILD.md) | 三平台本地/CI 构建、回归测试、发布流程、签名限制与校验 |
| [当前设计](docs/design.md) | 现行产品约束、数据流与降级行为 |
| [1.1.0 发布说明](docs/releases/v1.1.0.md) | 软件更新、资产、安装、已知限制与 SHA-256 校验 |
| [1.0.0 发布说明](docs/releases/v1.0.0.md) | 历史版本：首个多平台版（Windows 首发） |
| [更新记录](desktop/CHANGELOG.md) | 桌面端版本变化 |

- 版本只在 [desktop/src-tauri/Cargo.toml](desktop/src-tauri/Cargo.toml) 声明；应用名固定为 `RepoSwell`。
- 正式安装包由 GitHub Actions 构建并发布到 GitHub Releases；本地 macOS 预览构建位于 `desktop/dist/`，属于忽略的构建产物，不用于正式发布。
- 应用内不需要 Node、Rust 或本地服务器；所有数据和密钥都留在本机。DSH 与 Codex 仅为可选的本机研究引擎，不随安装包分发。
