## 桌面端迭代

- 桌面端是唯一产品，不恢复旧的 Web 版、CLI、MCP 或 Node 后端。桌面端数据独立保存在自己的 SQLite，不读取旧 Web 数据；针对桌面体验的分析，只查看桌面库的聚合。运行 `./insights.sh`，不读取业务表、搜索内容、标星、仓库名或密钥；尊重暂停。没有足够样本时不推断真实收益。
- 不在应用内引入 Node 服务、Web 服务端或开发机路径。内建的 GitHub 和模型请求、校验与存储放在 Rust，页面只通过 IPC 调用。可选 DSH 引擎只能以用户显式开启、由 Rust 调起的本地子进程接入，不打包 DSH 或其 Node 运行时，不修改用户的 DSH profile，并继续保留只读约束、引用复核与内建回退。用临时库、假 CLI 及模拟模型测试，不使用用户密钥。
- 提交可运行版本前执行 `source ./env.sh`、`cargo test --manifest-path src-tauri/Cargo.toml --release --locked` 和 `./build.sh`，检查本机签名。不要覆盖用户已安装的版本，除非用户要求更新。
- 发版按 `BUILD.md` 操作。版本只在 `src-tauri/Cargo.toml` 声明，同步锁文件和 `CHANGELOG.md`；不要改动固定的应用名、包标识或为每版另拷一份 App。
