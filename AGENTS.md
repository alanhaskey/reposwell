## 桌面端是唯一产品

- 本仓库只维护 Windows、Linux、macOS 桌面端（macOS 为 Apple Silicon + Intel / Universal），不再新增或恢复 Web 版、Web 服务、CLI、MCP 或 Node 运行时服务。可选的 DSH/Codex 引擎只能以用户显式开启、由 Rust 调起的只读本机子进程接入，不打包其运行时。
- 桌面端数据独立保存在本机 SQLite，不读取旧 Web 数据。针对桌面体验的优化，只查看桌面库的聚合；不把旧数据或模拟数据当作真实收益的依据。`./insights.sh` 只支持 macOS 本机数据库。
- 桌面端开发、验证和发版规则以 [desktop/AGENTS.md](desktop/AGENTS.md) 和 [desktop/BUILD.md](desktop/BUILD.md) 为准。1.0.0 以 Windows 首发；1.3.0 起软件更新默认每次启动自动检查一次 GitHub 官方仓库的正式 Release，打开「设置 → 软件更新」或点击「检查更新」仍可复查；不后台定时检查、不自动安装、不自动退出；下载必须通过同 Release 的 `SHA256SUMS.txt` 校验，更新包未签名。1.0.0 用户需手动下载 1.1.0 或更新版本一次。当前 1.2.1 发布沿用 staged 流程：`release/v1.2.1-windows`、`-linux`、`-macos` 分支依次建/追加同一 draft，验收后人工 `gh release edit v1.2.1 --draft=false`；tag 直接触发三平台构建/自动发布仅作为未来路径。Windows 自定义标题栏目前只有模拟 Windows 的 UI 回归覆盖，未在 Windows 实机验证；发布前不要声称已签名、已公证或已发布成功。仓库采用 MIT License（[LICENSE](LICENSE)）；第三方组件许可保留在各自文件中，不要把项目描述为其他许可证。
