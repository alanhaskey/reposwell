# RepoSwell · 仓潮

RepoSwell 是一个本地优先的 Windows / Linux / macOS 桌面应用（macOS 同时支持 Apple Silicon 与 Intel）：用中文描述需求，搜索 GitHub 和 Gitee，打开项目阅读 README、追问源码、比较候选并追踪更新。本仓库只维护桌面端，后续功能、修复与文档都以桌面端为唯一入口。

- **版本与发布**：1.0.0 以 **Windows 首发**（NSIS 安装包，不提供 MSI）；`release/v1.0.0-windows`、`release/v1.0.0-linux`、`release/v1.0.0-macos` 分支依次构建、验收后追加到同一 draft GitHub Release，最后由维护者人工发布（`gh release edit v1.0.0 --draft=false`）。tag 触发三平台自动构建/发布仅用于未来三平台同时发布的版本。
- **GitHub 仓库**：<https://github.com/alanhaskey/reposwell>；发布与下载见 <https://github.com/alanhaskey/reposwell/releases>。1.0.0 的资产、安装、已知限制与校验说明见 [1.0.0 发布说明](docs/releases/v1.0.0.md)。
- **签名提示**：1.0.0 的 Windows 安装包未进行代码签名，macOS 包为 ad-hoc 签名且未公证，当前没有应用内自动更新；安装前请核对 SHA-256 并阅读发布说明。
- **许可证**：仓库当前没有 `LICENSE` 文件；在明确授权前，不要假定可以复制、修改或再分发本仓库代码。

| 文档 | 内容 |
| --- | --- |
| [使用指南](desktop/README.md) | 功能、平台差异、数据与隐私边界、安装与更新 |
| [构建与测试](desktop/BUILD.md) | 三平台本地/CI 构建、回归测试、发布流程、签名限制与校验 |
| [当前设计](docs/design.md) | 现行产品约束、数据流与降级行为 |
| [1.0.0 发布说明](docs/releases/v1.0.0.md) | 资产、安装、已知限制与 SHA-256 校验 |
| [更新记录](desktop/CHANGELOG.md) | 桌面端版本变化 |

- 版本只在 [desktop/src-tauri/Cargo.toml](desktop/src-tauri/Cargo.toml) 声明；应用名固定为 `RepoSwell`。
- 正式安装包由 GitHub Actions 构建并发布到 GitHub Releases；本地 macOS 预览构建位于 `desktop/dist/`，属于忽略的构建产物，不用于正式发布。
- 应用内不需要 Node、Rust 或本地服务器；所有数据和密钥都留在本机。DSH 与 Codex 仅为可选的本机研究引擎，不随安装包分发。
