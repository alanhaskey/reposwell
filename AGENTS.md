## 桌面端是唯一产品

- 本仓库只维护 Windows、Linux、macOS 桌面端（macOS 为 Apple Silicon + Intel / Universal），不再新增或恢复 Web 版、Web 服务、CLI、MCP 或 Node 运行时服务。可选的 DSH/Codex 引擎只能以用户显式开启、由 Rust 调起的只读本机子进程接入，不打包其运行时。
- 桌面端数据独立保存在本机 SQLite，不读取旧 Web 数据。针对桌面体验的优化，只查看桌面库的聚合；不把旧数据或模拟数据当作真实收益的依据。`./insights.sh` 只支持 macOS 本机数据库。
- 桌面端开发、验证和发版规则以 [desktop/AGENTS.md](desktop/AGENTS.md) 和 [desktop/BUILD.md](desktop/BUILD.md) 为准。1.0.0 以 Windows 首发；当前 1.1.0 的软件更新只在用户打开「设置 → 软件更新」或点击「检查更新」时请求 GitHub 官方仓库的正式 Release，不后台自动检查、不自动安装、不自动退出；下载必须通过同 Release 的 `SHA256SUMS.txt` 校验，更新包未签名。1.0.0 用户需手动下载 1.1.0 一次。发布前不要声称已签名、已公证或已发布成功。
