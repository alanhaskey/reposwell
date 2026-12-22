# RepoSwell · 仓潮

RepoSwell 是一个本地优先的 macOS（Apple Silicon）桌面应用：用中文描述需求，搜索 GitHub 和 Gitee，打开项目阅读 README、追问源码、比较候选并追踪更新。本仓库只维护桌面端，后续功能、修复与文档都以桌面端为唯一入口。

| 文档 | 内容 |
| --- | --- |
| [使用指南](desktop/README.md) | 功能、数据与隐私边界、安装与更新 |
| [构建与测试](desktop/BUILD.md) | 从源码构建、回归测试、发版与签名 |
| [当前设计](docs/design.md) | 现行产品约束、数据流与降级行为 |
| [更新记录](desktop/CHANGELOG.md) | 桌面端版本变化 |

- 安装包与 App 位于 `desktop/dist/`，属于构建产物，不入库。
- 应用名固定为 `RepoSwell`，版本只在 [desktop/src-tauri/Cargo.toml](desktop/src-tauri/Cargo.toml) 声明。
- 应用内不需要 Node、Rust 或本地服务器；所有数据和密钥都留在本机。
