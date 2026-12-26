# RepoSwell · 仓潮 · 当前设计

目标是帮读者判断一个项目能否解决自己的问题，而非把 README 换一种语言展示。本文只写桌面端当前行为；行为变更时同步更新本文和回归测试。

## 产品边界

[Windows、Linux 与 macOS 桌面端](../desktop/README.md) 是仓库唯一维护的产品：Tauri + Rust 应用，页面通过内置 WebView 经 IPC 调用 Rust，不依赖本地服务或 Node 运行时。桌面巡检由 Rust 定时执行；首次观察只记录状态，后续变化与站内消息在同一事务落库，再由系统通知提醒（macOS 原生通知；Windows/Linux 经 tauri-plugin-notification）。权限由用户主动申请，系统拒绝时不影响站内消息。巡检不使用模型，统计只新增进入消息中心和打开动态的聚合计数。可选的 DSH/Codex 引擎只在用户显式开启时由 Rust 调起本地只读子进程，不随安装包分发。

桌面从 0.5.0 起通过 [provider.rs](../desktop/src-tauri/src/provider.rs) 统一公开项目资料、分支、检索与巡检。GitHub 保留原 `owner/repo` 标识；Gitee 使用 `gitee:owner/repo`，只在构造 API 路径和展示时去除前缀。页签、资料库、分支快照、版本摘要、模型解读和巡检都用完整标识，避免旧数据迁移及同名冲突。消息和巡检额外校验平台。平台 Token 分别存放在系统凭据存储（macOS 钥匙串、Windows 凭据管理器、Linux Secret Service；Linux 没有可用 Secret Service 时不能保存密钥），模型调用不读取平台凭据。

默认只搜索 GitHub。选择「全部平台」才并行提交检索词；两边按原排名交错，单侧失败保留另一侧并提示。语义模式共用一次改写和一次重排，简介引用必须可核对。Gitee 通过匿名公开搜索索引取候选，索引异常时尝试 V5；项目以 V5 的公开状态为准。GitHub 标星、趋势、热门和「懂我」仍限 GitHub。桌面统计按原语义/关键词口径计次，`search_all`、`search_gitee` 是子集，不重复相加。

### 版本与更新

应用名固定为 `RepoSwell`，版本只在 `desktop/src-tauri/Cargo.toml` 声明。Tauri 将其写入应用包；macOS 关于面板读取 `CFBundleShortVersionString`，Windows/Linux 关于对话框显示包版本；设置接口返回编译时版本号，不接受用户配置覆盖。macOS 的菜单和设置按钮汇合到同一原生关于面板；Windows/Linux 没有原生菜单栏，由设置页的「关于 RepoSwell」按钮打开对话框。macOS 本机预览构建（`build.sh`）验证版本、签名与 arm64+x86_64 通用二进制后，将整包移入固定的 `desktop/dist/RepoSwell.app` 并生成 `dist/RepoSwell-macOS-universal.zip`；正式发布资产由 GitHub Actions 构建。详见[构建与测试](../desktop/BUILD.md)和[更新记录](../desktop/CHANGELOG.md)。

### 平台差异与发布

- 最新已发布版本 1.3.0（Windows 首发、三平台资产）：Windows 只提供 NSIS 安装包（不提供 MSI）；Linux 提供 deb 与 AppImage；macOS 提供 Apple Silicon + Intel 通用 DMG 与 ZIP。1.0.0 是首个多平台版本；1.1.0 新增页签内软件更新；1.2.0/1.2.1 增加 15 条分页懒加载、最近 30 个版本发布、文件目录面包屑、项目创建日期与 Windows 应用内标题栏等；1.3.0 新增新手引导、模型 API Key 验证、DSH/Codex 检测增强与一键安装、Windows 默认关闭到托盘、默认每次启动检查更新（见[更新记录](../desktop/CHANGELOG.md)与 [1.3.0 发布说明](releases/v1.3.0.md)）。当前源码版本 1.4.1 尚未发布，新增只读 Issues 页签、Issues 中文翻译/双语对照、转圈 loading + 短句和默认开启的「关闭窗口时保持运行」开关。发布流程、分支/tag 触发与资产命名见 [构建与测试](../desktop/BUILD.md)；[1.2.1 发布说明](releases/v1.2.1.md)、[1.1.0 发布说明](releases/v1.1.0.md) 与 [1.0.0 发布说明](releases/v1.0.0.md) 保留历史。
- 1.3.0 的发布采用 `release/v1.3.0-windows`、`-linux`、`-macos` 分支依次向同一 draft Release 追加资产，验收后人工 `gh release edit v1.3.0 --draft=false` 发布；不依赖 push tag 自动发布（draft 创建后同一 tag 再 push 不能可靠触发 `on: push tags`）。当 tag 触发 `prepare` 时，若该 Release 已正式公开发布（非 draft、非 prerelease）且 6 个预期资产（Windows exe、Linux deb/AppImage、macOS DMG/ZIP、`SHA256SUMS.txt`）齐全，`skip=true` 并跳过全部重建，避免 staged 发布完成后 tag 事件重复覆盖；tag 直接触发三平台构建并在三平台全部成功后自动发布，仅作为未来三平台同时构建的路径。
- macOS 保留原生菜单栏、AppKit 通知/关于/目录选择/钥匙串与 Core Text + Quartz 直接导出 PDF；Windows/Linux 没有原生菜单栏（快捷键用 Ctrl），通知经 tauri-plugin-notification，目录选择经 tauri-plugin-dialog，凭据分别存 Windows 凭据管理器与 Linux Secret Service，PDF 通过只读打印视图与系统打印对话框“另存为 PDF”。关闭窗口的行为由「关闭窗口时保持运行」开关控制（默认开启，独立于自动检查）：Windows/Linux 隐藏到托盘（托盘不可用时直接退出），macOS 只隐藏到 Dock；Windows/Linux 托盘菜单「退出 RepoSwell」、macOS ⌘Q 或菜单才能完全退出。关闭该开关后，关闭窗口按平台默认行为退出。
- Windows 使用无边框自定义标题栏：`tauri.windows.conf.json` 设置 `decorations:false` 并保留系统阴影，顶部 `header` / `.brand` 的 `data-tauri-drag-region` 负责拖动与双击最大化（Tauri 自带 `internal_toggle_maximize`）；`#window-controls` 由前端窗口 API 提供最小化、最大化/还原、关闭，并通过 `core:window:allow-minimize`、`allow-toggle-maximize`、`allow-is-maximized`、`allow-close` 授权；`resize` 时重新读取最大化状态。Linux 保持原生装饰，macOS 保持 `titleBarStyle:"Overlay"`。新增的 Windows 窗口外观目前只有模拟 Windows 的 UI 回归，未在 Windows 实机验证。
- 应用数据目录：macOS 为 `~/Library/Application Support/local.ga.github-assistant`；Windows 为 `%LOCALAPPDATA%\local.ga.github-assistant`（由 `tauri.windows.conf.json` 的 `$LOCALDATA` 决定）；Linux 为 `$XDG_DATA_HOME/local.ga.github-assistant`（默认 `~/.local/share`）。`insights.sh` 只读取 macOS 数据目录。macOS 沿用原 Preview 的应用标识、数据库与 `local.ga.github-assistant` 钥匙串服务名；Windows/Linux 自 1.0.0 起使用相同标识与服务名约定但没有更早的旧数据。
- 1.3.0 的 Windows 安装包与更新包未进行代码签名，macOS Release 构建采用 ad-hoc 签名且未公证。软件更新见下节；签名、公证和下载校验的限制见 [构建与测试](../desktop/BUILD.md) 与 [1.3.0 发布说明](releases/v1.3.0.md)。

### 软件更新（1.1.0 起）

- 设置页新增「软件更新」页签；[updates.js](../desktop/ui/updates.js) 在每次 `boot()` 的界面建立后调用 `startup()`，非阻塞地执行一次 `update_check(force:true)`（强制刷新，不受 6 小时缓存限制）；失败保持安静，不阻塞启动。发现新版本时调用 `onAvailable` 显示轻提示并在设置入口加 `.has-update` 标记，但不自动下载或打开。打开页签时调用 `update_check(force:false)` 复用本机 `app-update:latest` 的 6 小时缓存，点「检查更新」传 `force:true` 强制复查；没有后台定时轮询。只请求 `https://api.github.com/repos/alanhaskey/reposwell/releases/latest` 的正式 Release，`draft`/`prerelease` 不参与。匿名检查被 GitHub 限流（403/429）且已保存 GitHub Token 时才重试一次，Token 只发给 GitHub API；检查不上传用户数据，更新说明正文不写入统计。
- [update.rs](../desktop/src-tauri/src/update.rs) 按 semver 比较当前版本与最新正式版，只有 latest > current 才显示更新。按平台从 Release 资产中选择：Windows x64 为 `RepoSwell-<v>-windows-x64-setup.exe`，Linux 在 `APPIMAGE` 环境变量存在时选 `...-linux-x64.AppImage`、否则 `...-linux-x64.deb`，macOS 选 `...-macOS-universal.dmg`；资产名与下载地址必须与 `https://github.com/alanhaskey/reposwell/releases/download/<tag>/<name>` 完全匹配。当前平台无匹配资产时返回 `asset:null`，界面提供 Release 页面链接。
- 下载前必须读取同一 Release 的 `SHA256SUMS.txt`，要求其中当前平台资产的 SHA-256 唯一且格式正确（缺失、冲突、格式异常均拒绝）；GitHub 资产 `digest` 有值时也须一致。下载复用 [download.rs](../desktop/src-tauri/src/download.rs) 的安全传输、大小限制、临时文件、原子保存和平台来源标记；取消复用 `cancel_download(job)`，任务中心显示进度；`update-progress` 的 phase 为 `downloading`/`verifying`/`saving`。更新包存到应用数据目录 `updates/<version>/<asset>`（与 `backups/` 同级），并写入 `updates/downloaded.json`；成功下载清理旧版本目录，当前版本已校验的包可复用而无需重下。
- `update_open` 读取本地记录：要求版本比当前新、文件位于 `updates/` 内、大小和重新计算的 SHA-256 匹配；不一致会删除文件与记录并要求重新下载。通过后由系统打开：Windows NSIS 安装程序；Linux AppImage 设置可执行并启动，deb 交给系统；macOS 打开 DMG。不会静默安装，也不会自动退出 RepoSwell；界面提示用户先退出再完成安装。1.0.0 没有此入口，需手动下载 1.1.0 或更新版本一次。
- 更新相关统计只记录聚合事件：`update_check`、`update_download`、`update_download_cancel`、`update_download_error`、`update_open`（次数/耗时），不保存更新说明正文、仓库内容或用户数据。更新说明正文在页签内按纯文本显示（不解析 HTML）。当前仍无 `tauri-plugin-updater`、无自动安装、无后台定时轮询；启动时默认的一次检查只负责发现并提示。更新包未使用发行证书签名，macOS 为 ad-hoc 且未公证。

### 核验与凭据状态

从 0.7.2 起，macOS [本机构建](../desktop/build.sh)固定 Apple Development 证书，并校验应用标识 `local.ga.github-assistant.preview`、证书指纹、签名完整性及 arm64+x86_64 通用二进制。旧临时签名依赖单次构建的代码哈希；新旧签名切换时可能需要重新授权。后续版本使用[跨构建签名测试](../desktop/test/signing.sh)核对双方的指定要求（仅 macOS）。登录钥匙串服务仍为 `local.ga.github-assistant`，三项凭据分别按需读取，不合并、不修改系统访问控制；Windows/Linux 使用相同服务名存入系统凭据存储。CI 的 macOS Release 构建用 ad-hoc 签名且未公证，Windows 未做代码签名；正式签名/公证需要外部证书或凭据。

- 公开搜索、系统凭据配置标志和账号认证是三个不同的状态。`verify_github`、`verify_gitee` 无入参，仅由显式操作触发，分别读取对应平台已保存的 Token，仅通过 Bearer 请求该平台固定的当前用户接口，禁止跟随重定向。成功只给界面返回登录名；不保存账号、结果和服务端错误正文。编辑或切换时丢弃旧响应。
- 语义改写同时提取最多 6 个必要条件和偏好，每项最多 3 个同义词，复用到重排和手动核验。`verify_candidates` 使用 [evidence.rs](../desktop/src-tauri/src/evidence.rs) 在本机查找原文片段；不向模型发送 README，也不自动执行分析。单批 1–8 个有效、不重复的仓库 ID；30 分钟内的公开档案可复用，其他项目先读元数据确定公开再读 README。部分失败保留可用字段，受限平台暂停本批后续请求。
- 逐行按字面匹配，在前 2 万行中跳过围栏代码、注释、图片和超长行，识别常见否定或计划中表述，不能替代语义证明。可能镜像按明确来源或同项目名且去首尾空白后相同的长 README（至少 1024 字节）提示。核验只计批次数与耗时（`verify_candidates`）、数据不完整批数（`verify_partial`），不记录查询、账号、仓库或引文，遵守统计开关。

### 打开项目、问项目与恢复工作区

- `opening.rs` 合并同一项目、同一刷新模式的在途任务。3 个资料请求槽中后台最多占 2 个，后台项目解读最多占 1 个模型槽。新鲜快照直接返回；旧快照先展示再刷新。按请求 ID 处理 `repo-preview`（缓存、基本资料、README）、`repo-profile`（档案）和最终结果，旧阶段不能覆盖新阶段。收到 README 即开始解读，不等待目录、提交数和贡献者。临时阅读数据与完整快照分开，发布在访问时加载。刷新资料不强制重新生成解读。
- `research.rs` 每次验证公开性，按平台、仓库和提交读取树；树不完整时回退到有限的目录遍历。模型最多进行 3 轮定位，每轮最多 4 个读取请求，最多同时读取 2 个文件；初次作答缺失引用、格式不符或依据不全时追加一次补查及复核。最多 18 段原文，单文件不超过 1,000,000 字节。跳过隐藏路径、疑似凭据、生成物和非文本；只读取树内路径。模型给出的引用必须处于实际展示给模型的行范围，程序自己构造原文和固定提交链接，不采信返回的 URL。范围验证不是对结论的事实背书。单轮大仓库研究不保证穷尽所有代码。公开树路径可缓存 24 小时。`research/retrieval.rs` 组合中英文提示、路径索引与已读文件全文匹配；`research/answer.rs` 为实际展示的证据片段分配编号，逐条验证要点，部分错误不抹掉其余有效依据。只有明确指定来源的结论才能通过，纯关键词命中只作为定位线索。 [research.js](../desktop/ui/research.js) 用隔离的 [markdown.js](../desktop/ui/markdown.js) 渲染通过校验的回答（启用软换行）；数字引用只在 Markdown 解析完成后、非 `code`/`pre`/`a` 的文本节点里变成核对按钮，回答中的相对文档链接只打开原站对应提交的文件，图片不自动加载。回答下的引用文件列表是默认收起的 `details`（`turn.sourcesOpen` 保留本窗口内的展开状态），摘要显示条数；`.ask-source-list` 最大高度 `min(320px, 45vh)` 并内部滚动。点击回答中的数字引用会先展开该列表，再打开并定位对应引用。
- 问项目对话保存在 [store/threads.rs](../desktop/src-tauri/src/store/threads.rs) 的 SQLite `research_threads` 表，按 `[仓库, 分支, 版本]` 的窗口上下文键隔离。`research_threads`、`save_research_thread`、`delete_research_thread` IPC 分别负责启动加载、每轮成功或展开状态变化后的保存、清空对话时删除；关闭项目页签不再删除线程。保存内容含问题、回答、已校验的引用与原文片段、文件列表、版本、引擎及 DSH sessionId，不保存样本临时句柄和选区，也不写入使用统计。每条最多 24 轮、2 MB，不随「可重建缓存」的定期清理而过期；设置页显示对话数量和体积，卡片上的清空问项目对话按钮会单独清空该表与内存对话，清空可重建缓存不会触碰它。`session.js` 仍只保存窗口布局，不把问答写入窗口会话。
- 问项目右上角的放大/缩小图标按钮切换 `research-wide`（无可见文字，label 与 title 仍说明动作）：项目 `#scroll` 隐藏，`#research` 用完整主内容区，内部线程最大宽 980px；再点恢复并排。宽屏状态 `thread.wide` 随对话保存，`sourcesOpen` 等交互状态也一起保存；`clearConversations` 在缓存被统一清理后同步清空内存线程。
- `research/samples.rs` 只接收后端签发的临时 ID；可标记的最近 64 轮在进程内暂存，24 小时后不可新增保存。显式标记后由 `store/samples.rs` 单独存入 `research_samples`，只含随机 ID、时间、版本、状态及基础遮盖后的单轮问题和回答。启动、每五分钟和写入时清理 14 天前的样本。无上传和自动训练；不由统计脚本查询正文。使用样本复盘前需用户明确指定，默认仍只看汇总。
- 翻译按原文 UTF-16 偏移发出分块结果，优先当前可见行，最终按源顺序拼接。`jobs.rs` 以任务类型和 ID 隔离暂停/继续/取消；排队后重查暂停状态。恢复时只允许读取完整译文缓存，未命中不得调用模型。`session.js` 用白名单保存工作区元数据，不保存选区、问答、搜索和表单输入。
- `preview_readme`、`preview_cached`、`translate_first` 分别记录发出网络 README 预览、旧快照预览和首块翻译结果的耗时，非界面绘制耗时；`profile` 现包含排队，不应直接和旧版本均值比较。0.8.1 起 `research_grounded`、`research_partial`、`research_insufficient`、`research_cancel`、`research_incomplete` 区分有据、部分有据、证据不足、取消和调用失败。`research_retry` 是单次问答内的补查，不计为新提问。旧 `research` 完成数不等于有据回答，不能直接比较。用量仍按 `research` 汇总，统计不采集问题和源码。

### DSH 本机研究引擎

- 设置项 `researchEngine` 默认 `builtin`；显式选择 `dsh` 运行本地 DSH（下面几项），选择 `codex` 运行 Codex（下一节）。`dshCommand` 可指定可执行文件；留空时依次检查 `DSH_BIN`、`DSH_NODE_EXECUTABLE` + `DSH_INSTALL_DIR`、RepoSwell 托管目录、PATH/常见包管理器目录，以及 macOS 的 `/Applications`、`~/Applications` 和 Windows 的常见安装位置（详见下文「引擎检测、一键安装、模型 Key 验证与新手引导」）。未找到或运行失败时不会回退并重复调用，避免双份计费；用户可切回内建引擎。
- [research/dsh.rs](../desktop/src-tauri/src/research/dsh.rs) 对小型仓库使用 GitHub 文本快照。它以比内建研究更宽的下载预算建立独立的源码索引缓存，再把已过滤并遮盖的语料以提交为边界写入应用数据目录的 `dsh-workspaces/<repo-hash>/v1/<sha>/`；使用独立的 `dsh-home`，以 headless、`--json`、`--permission-mode read-only`、`--approval-policy never` 运行 DSH，并用临时 profile 覆盖禁用 shell、网页工具和设置当前模型。模型接口和密钥只通过子进程环境传入；DSH 使用 Messages API，因此官方 Chat Completions 地址 `https://api.deepseek.com`（或 `/v1`）映射为 `https://api.deepseek.com/anthropic`，其他接口地址原样传入。
- 大仓库走 [research/repo_tool.rs](../desktop/src-tauri/src/research/repo_tool.rs) 的渐进模式：元数据超过约 64 MiB、已有渐进工作区，或完整快照尝试返回空时使用。它不下载源码归档，而是以固定提交的 GitHub tree 路径清单建立 `RepoAccess` 状态和 `dsh-workspaces/<repo-hash>/progressive-v1/<sha>/` 工作区，在同一次 `--patch` 追加 `insert` 的 `@deepseek-ai/dsh-mcp-client` 行（同可执行文件的隐藏 `--reposwell-repo-tool` stdio 模式），并禁用 `tool-fs`、`tool-fs-search`。工具 `list_directory` / `search_paths` / `search_code` / `read_file` / `read_files` 只接受这个提交里已确认可读的路径（初始清单、Contents API 懒加载到的条目，或 `search_code` 后用 raw HEAD 确认的路径）；`read_file` 从固定 SHA 的 raw.githubusercontent.com 取单个文件、应用同一 `clean_code`，每次最多 400 行或 96 KiB，单文件上限 1 MB，并缓存到渐进工作区。`read_files` 可一次批量读取 1–6 项（逐项沿用 `read_file` 的限制），先通过 `JoinSet` 并发抓取缺失文件（本地缓存与已落盘文件跳过），总返回预算 64 KiB，放不下的项列出路径并提示单独读取。命令配置只在 `dsh-config/` 写公开的仓库路径状态，不写模型或平台密钥。
- 若 `Reader::paths_info` 的递归 tree 返回 `truncated:true` 或失败回退，缓存的 `research-tree:2` 记录 `lazy:true`，并把该标记放入 `RepoAccess`。懒加载模式的 `list_directory` 对尚未列出的目录请求带 `ref=<sha>` 的 GitHub Contents API，把可读文件和目录加入 `allowed` / `dirs`，随后写回 `dsh-config/repo-access-*.json`；`prepare_progressive` 在下次提问前合并这些发现，避免被初始清单覆盖。设置里有 GitHub Token 时，它只经子进程环境 `REPOSWELL_GITHUB_AUTH` 传给 DSH（再传给 MCP 子进程），不写 state 或 patch；无 Token 时仍可匿名请求 Contents API，但受 GitHub 限流。`search_code` 走 GitHub `/search/code`，用 `repo:` 限定仓库；因为该接口只看默认分支，结果只作为候选，lazy 模式用 raw HEAD 确认当前提交路径后加入允许集合，最终仍必须 `read_file` 在固定提交中读原文。
- DSH 的 `--json` 文本采用两步转发：`run_dsh` 收到已提交 assistant 的 `text` 事件就调用 `stream` 回调，Tauri 发出 `research-stream`（`id` + `text`）；`research.js` 累加进 `thread.job.draft` 并用 `.ask-draft` 渲染「实时预览 · 尚未核验」。正式 `final` 仍必须通过引用核验后才进入会话，预览随之替换。headless 只提供按步骤提交的 `text`，不是逐 token 流；`thinking` 不当作回答。内建引擎仍是整轮 JSON，不变。
- 渐进模式的工作区起初为空，提示词要求 DSH 先看目录再按行分段读取，不假设未读文件；完整快照仍走原 DSH 文件工具。`finish_response_from_workspace` 只从该工作区的已取文件核对 `[路径:行]`，不存在或越界的引用仍会让结果降为 `partial` / `insufficient`。sessionId 和 cwd 在同仓库/提交的追问中保持一致，因此可以续接 DSH session。
- 同一仓库、分支和提交的对话把 DSH 返回的 sessionId 随问项目对话保存到本机 SQLite；追问传 `--session-id`，不再重复塞入最近 6 轮。首次对话仍会把已有对话作为背景输入。DSH session 状态留在 DSH 自己的目录，但通过已保存的 sessionId 在重启后仍可续接；点「清空对话」或清空问项目对话后下次提问不再带该 sessionId。
- 只有退出码为 0 且 `final.reason.kind` 为 `completed` 才接受回答；DSH 的 `final.text` 中只接受 `[相对路径:行]` / `[相对路径:起始行-结束行]` 形式的来源标记，服务端按完整快照的内存索引或渐进工作区核对路径、行范围和原文；有效的改成可展开引用，无法核实的标记计数会让结果降为 `partial`（没有有效引用则是 `insufficient`）。`engine: "dsh"` 和 `sessionId` 随结果返回；`research_dsh` 记录次数和耗时，结果分类仍沿用 `research_*`。完整快照模式的 DSH 文件读取不受内建逐文件白名单约束；渐进模式禁用原生文件工具，仅能使用 RepoSwell 的只读仓库工具。

### Codex 本机研究引擎

- 设置项 `researchEngine` 增加 `codex`；`codexCommand` 可指定可执行文件，留空时依次检查 `CODEX_BIN`、RepoSwell 托管目录、PATH 和共享的常见安装目录（包含 `.local/bin`、`.bun/bin`、`.volta/bin`、`.cargo/bin`、nvm/fnm 版本目录；Windows `%APPDATA%\npm`、`%LOCALAPPDATA%\Programs\OpenAI\Codex\bin`、`%LOCALAPPDATA%\OpenAI\Codex\bin`、`%USERPROFILE%\.codex\packages\standalone\releases\*\bin`、`%LOCALAPPDATA%\pnpm`、`%LOCALAPPDATA%\Microsoft\WinGet\Links` 等；Linux `~/.npm-global/bin`、`/usr/local/bin`、`/usr/bin`、`/snap/bin`；macOS `.npm-global/bin`、`Library/pnpm`、`/opt/homebrew/bin`、`/usr/local/bin`）。`codex_status` 返回 `available` / `label` / `managed` / `version` / `path` / `message`。未找到或运行失败时不回退、不重复调用。Codex 使用本机 Codex CLI 自己的登录、配置与默认模型/额度；RepoSwell 不读取或保存其凭据，不把它计入本应用的 Token 统计，只记录 `research_codex` 次数和耗时。即使应用没有 DeepSeek 模型密钥也可以选 Codex。
- [research/codex.rs](../desktop/src-tauri/src/research/codex.rs) 复用 DSH 的 `ensure_workspace`、`prepare_progressive`、`prefer_progressive`、`finish_response(_from_workspace)` 和渐进状态文件。先以 `codex --ask-for-approval never exec --json --sandbox read-only --color never --skip-git-repo-check -c project_doc_max_bytes=0 ... -` 运行；大仓库时追加 `-c mcp_servers.reposwell.command=...` / `args=...`，挂载同可执行文件的 repo MCP server，并像 DSH 一样只在渐进模式把 GitHub Token 通过子进程环境传递。给 Codex 的 PATH 会补上命令所在目录和常见 Node 目录，避免从 GUI（Finder、资源管理器或桌面快捷方式）启动时 npm 的 `#!/usr/bin/env node` 包装找不到 node。Windows 的 `.cmd`/`.bat` 包装经 `cmd.exe /D /C call` 启动，优先使用 `.exe`。
- Codex 的 JSONL 解析与 DSH 分开：读取开头的 `thread.started.thread_id`、`turn.started`、`item.completed` 的 `agent_message`（同时把文本交给 `research-stream` 做本地未核验预览）和其他工具类型的中文进度、`turn.completed`、`turn.failed` / `error`。只有进程退出成功且有 `turn.completed`、没有 `turn.failed` 才继续；重试期间的 `error` 只留作失败诊断，不单独判死。最终回答优先取 `--output-last-message` 文件，否则取最后一个 `agent_message`；通过与 DSH 相同的 `finish_response` 核验并把 `engine` 改为 `codex`。`research-dsh` 的 `stream` 与引用核验结果形状不变。
- Codex thread 标识作为 `codexSession` 单独保存进 `research_threads` 的对话 JSON（不触碰 `dshSession`）；追问走 `codex exec ... resume <id> -`，继续使用同一快照/渐进 cwd。切换引擎后得到的新结果会清掉另一个引擎的 session，清空对话/问项目对话同样清空 `codexSession`。`research.js` 在 `researchEngine === 'codex'` 时不再要求应用有模型 key，设置页新增 Codex 可执行文件和状态；`DSH 可执行文件` / `Codex 可执行文件` 只在选中对应引擎时显示。实时预览与 Codex 的已提交 assistant 文本对应，不是逐 token 流；内建引擎仍是整轮 JSON。

### 引擎检测、一键安装、模型 Key 验证与新手引导

- [research/engines.rs](../desktop/src-tauri/src/research/engines.rs) 集中提供托管目录、共享搜索目录、检测补充和按需安装。检测顺序：显式配置/环境变量 → `engines/<engine>/install.json` 指向的托管文件 → 共享搜索目录（含 npm/pnpm/volta/bun/cargo、nvm/fnm 各版本 bin；Windows 另有 `Programs/OpenAI/Codex/bin`、`.codex/packages/standalone/releases/*/bin`、`AppData/Roaming/npm`、`WinGet/Links` 等；macOS 另查 `/Applications`、`~/Applications` 与 `/opt/homebrew/bin`；Linux 另查 `/usr/local/bin`、`/usr/bin`、`/snap/bin`）→ `PATH`。DSH Desktop 在 Windows 上按安装目录名（含 dsh/harness/deepseek）扫描 `%LOCALAPPDATA%\Programs`、`Program Files` 等位置。识别桌面应用时会读取 asar JSON 头：DSH NEXT 使用 `resources/app.asar/node_modules/@deepseek-ai/dsh/lib/bin.js`；DeepSeek Harness 官方桌面版使用 `resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js`（带 `--expose-internals`），入口不匹配时回退到该应用自带的 `resources/runtime/cli/bin/dsh(.cmd)` 启动包装；仍不匹配的桌面应用会被跳过，避免误选后报 `Cannot find module`。`dsh.rs` 的失败摘要优先提取 `Error: ...` 行，界面三行折叠仍能看到缺失模块路径和引擎标签。`codex.rs` 的 `Runner` 保留原始解析路径，Windows `.cmd` 包装也以原始路径补全 Node `PATH`，不再用 `cmd.exe` 的目录。
- 只有用户点击「一键安装」才发请求；`engine_install` 使用 `jobs::Kind::Engine`、按 `job` 发出 `engine-progress`（阶段/消息/字节数），`engine_install_cancel` 取消。安装写入应用数据目录下的临时 staging 目录，校验成功后重命名到 `engines/codex` 或 `engines/dsh`，失败/取消会清理 staging。安装不修改用户 PATH、全局 npm 前缀、DSH profile、Codex 登录或配置。Codex 从 `openai/codex` 最新正式 GitHub Release 按 OS/架构选 `.tar.gz` 资产，要求 `digest` 为 `sha256:` 并核对大小/哈希；DSH 从 nodejs.org 下载官方 Node.js 26.15.1（以 `SHASUMS256.txt` 校验），再通过该 Node 的 npm 将 `@deepseek-ai/dsh@0.3.0-rc.4` 安装到私有前缀；两者都执行 `--version` 验证。安装成功后设置 `research_engine` 为已安装引擎；任务中心显示 `安装 DSH/Codex 引擎`、阶段状态、下载进度与取消按钮。Windows 安装路径与流程尚无实机验证，仅有单元测试/模拟 UI；引擎安装使用真实网络下载与系统进程，不属于模拟模型的离线测试范围。
- [verification.js](../desktop/ui/verification.js) 的 `modelConnection` 提供「验证 API Key」：`model::verify_model` 先按设置同一规则校验 HTTPS 接口、模型名和 Key 字符，POST `{base}/chat/completions`，最小 `max_tokens: 8` 请求（DeepSeek 官方 host 带 `thinking: {type: "disabled"}`），20 秒超时；对 401、403、404、429、400/422 与其他状态给出中文提示，并要求返回非空 `choices`。未填写新 Key 时仅在已保存 Key 且接口地址相同的情况下复用旧 Key；修改接口必须重填。验证不保存设置或 Key，界面在输入变化时清除结果。
- [app.js](../desktop/ui/app.js) 新增「新手引导」页签（可在「发现」菜单、设置工具栏「新手引导」按钮或首次启动自动打开）：当没有已保存的会话/页签，且模型 Key、GitHub/Gitee Token 与资料库都为空时，启动会进入引导并把本机标记写入 localStorage，之后不再自动弹出。引导分为模型配置（可跳到设置）、搜索/阅读/问项目、可选 GitHub Token、可选本机引擎四步；引擎状态复用 `engines.controls()` 的检测、重新检测、一键安装与任务中心进度。模型或设置保存后会刷新引导中的已配置状态。
- 关闭窗口由 `main.rs` 的 `hide_on_close(tray_ready, keep_running)` 决定：`tray_ready && keep_running` 时 `prevent_close` 并隐藏；托盘菜单「退出 RepoSwell」仍调用 `app.exit(0)`。`watch::Options.keep_running` 默认 `true`；设置中的「关闭窗口时保持运行」是独立开关，不受自动检查开关禁用。旧 `watch_options` 里的 `background` 字段仍可反序列化，但迁移后不沿用旧值（统一采用新默认开启），后续仅写 `keep_running`。

### 只读 Issues、加载动画与关闭窗口开关

- [issues.rs](../desktop/src-tauri/src/issues.rs) 的 `issues(name, force)` 只发公开 GET：使用现有平台 Token（若已保存）访问 GitHub `/repos/<slug>/issues` 或 Gitee `/repos/<slug>/issues`，参数 `state=all&sort=updated&direction=desc&per_page=50`；过滤含 `pull_request` 对象的条目，只保留 Issues。规范化 `number/title/state/author/labels/comments/created/updated/body/truncated/url`，正文最多 24,000 字，按更新时间倒序取最近 30 条；`issues:1:<name>` 缓存 30 分钟，`force:true` 绕过。无任何评论、关闭、编辑或新建请求。单测覆盖 GitHub/Gitee 字段与 Pull Request 过滤；公开仓库真实 API 可由 `issues::tests::live_public_issues_for_github_and_gitee` 手工验证。`translate::translate_issue` 分别翻译标题与正文，复用现有 `translate::run` 的分块与 90 天文本缓存；空内容拒绝，错误带「标题翻译失败/正文翻译失败」前缀，不记录写操作。
- [ui/issues.js](../desktop/ui/issues.js) 的「问题」页签位于「文件」和「发布」之间；首次进入时才请求 `issues`（不随项目档案加载），分页复用 `createPager`（每页 15 条），可按全部/开放/已关闭筛选，展开时用现有安全 Markdown 管线渲染正文（不执行 script/HTML 事件），显示标签、作者、更新时间、评论数；不渲染外部链接或任何写操作表单。每个展开的问题都有「译成中文」「双语对照」，问题工具栏的同样按钮作用于当前显示的一批问题；译文状态存于页签的 `issueTranslations`，双语模式用 `parallelText` 在译文旁显示原文，切换「看原文/看译文」不重复请求模型。Issue 打开状态与列表保存在页签对象中，`session.js` 的 pane 白名单包含 `issues`；切换分支时回到文件页。后端缓存与筛选逻辑保证 Gitee 的字符串编号（如 `IL67YF`）也能展示。
- [ui/elements.js](../desktop/ui/elements.js) 新增 `loading(label)`：`.loading-animation` 内是 `LoaderCircle` 转圈图标（`.spin`）加可见的短句 `.loading-label`，`role="status"` 与 `aria-label`/`title` 保留阶段语义；`busy()` 改为复用它。项目初始加载与解读阶段、趋势/懂我/搜索/作者/收藏/文件等整块占位使用转圈 + 短句（如「正在生成项目解读…」），不再显示「基础档案已就绪，正在生成项目解读…」等长句；用量读取、存储读取、翻译选区、引擎检测等也使用转圈动画。动画在 `prefers-reduced-motion` 下自动停止。操作进度（更新、翻译、下载、任务中心）仍保留文字与百分比。
- 关闭窗口开关：`watch::Options.keep_running` 默认 `true`；`notifications.js` 始终渲染 `role=switch` 的「关闭窗口时保持运行」，且不受「自动检查项目动态」关闭影响；旧 `background` 仅作反序列化兼容，不参与新语义。`main.rs` 的 `hide_on_close(tray_ready, keep_running)` 在平台有托盘/Dock 且开关开启时 `prevent_close` 并隐藏，否则按平台默认行为退出；托盘菜单「退出 RepoSwell」继续使用 `app.exit(0)`。

### 克隆与作者页

- macOS 的 `clone_repo/picker.rs` 在主线程用 AppKit 异步选择目录；Windows/Linux 的 `clone_repo/picker_portable.rs` 经 tauri-plugin-dialog 选择目录。回调只发送一次 `Result<Option<String>, String>`，不跨语言强转通道指针或手动释放字符串。仅确认后更新 `prefs` 的父目录；路径不写入前端存储、统计和模型输入。
- `clone_repo.rs` 校验仓库、分支和已选父目录，使用平台固定 HTTPS 地址、系统 Git 和独立进程组。`clone_repo/progress.rs` 并行读取 Git 标准错误流，按回车和换行分隔，只发送白名单阶段、中文短消息和可选阶段百分比；不转发原始输出。`ui/cloning.js` 按任务 ID 接收事件，最终以克隆命令返回值为准。
- Git 只写入父目录内独立的临时目录。取消与保存互斥；取消时终止进程组并回收子进程。最终以 `RENAME_EXCL` 发布，不替换中途出现的目标。失败、取消后回收临时目录。
- `provider::author_repositories` 按平台分别调用 GitHub 用户仓库 API 或 Gitee V5 用户仓库 API，最多 30 条一页并限制页数；GitHub 私有、非法标识及 Gitee 非明确公开的仓库不返回。平台凭据只交给对应 API origin，不与 clone URL 混用。作者卡片不写个人仓库清单到本机统计。克隆只计 `clone_start`、成功 `clone`、`clone_cancel` 与 `clone_error` 的汇总及耗时，不记仓库、分支或目录路径。

### 源码索引与发布下载

- `research/index.rs` 仅在提问且重新确认公开性后工作。按平台、仓库、提交 SHA 隔离，最多缓存 2 份索引，30 分钟后不再复用。GitHub 以固定提交匿名请求 codeload，不发送平台凭据、不跟随重定向。内建引擎在元数据超过 48 MiB、快照请求超过 8 秒或压缩包超过 12 MiB 等情形回退为逐文件读取；DSH 使用单独的缓存键（`<repo>:<sha>:dsh`）与预算：忽略 48 MiB 元数据门槛，源码包上限 64 MiB、解包上限 128 MiB、请求超时 60 秒。Gitee 直接按需索引。源码归档仅在内存顺序读取，不解包到磁盘，不执行项目代码。
- 只索引已取得目录内、通过路径过滤的普通文本，跳过软链接、二进制和 LFS 指针。安全边界为展开流 80 MiB、源码 16 MiB、最多 5,000 个文件和 65 万个词项位置。索引按标识符、驼峰和下划线分词，优先定义和低频词；命中行只参与检索，引用仍经 `research/answer.rs` 校验。`source_index_build`、`source_index_hit`、`source_index_fallback` 分别计快照构建、内存复用和按需模式，不代表答案质量。
- `download.rs` 用独立任务 ID 关联连接、传输、校验、保存。取消与最终发布互斥，受理后丢弃网络响应及临时文件。完成以原下载命令为准，进度不能宣布成功。只在 Rust 计 `download_start` 与终态 `download`、`download_cancel`、`download_error`。0.8.1 及更早仅有成功次数，不能据此计算取消率或下载耗时。

### 找回收藏和标星

- 「我的收藏」使用已加载的本机收藏，保留 GitHub 和 Gitee 的完整项目标识；「我的标星」只展示 GitHub 账号标星的公开项目。页内搜索分别保留在各页签内存，不调用全局检索和模型。分批渲染应在匹配之后进行，不能只查屏幕上的项目。
- [标星同步](../desktop/src-tauri/src/github/stars.rs)按标星时间倒序，每页请求 100 条，根据 `Link` 的 `next` 关系继续请求同一个官方接口，不跳转到响应中的网址。按完整仓库名忽略大小写去重，私有条目不进入结果和缓存。账号配置变更后停止旧请求的后续翻页。
- 前台完整列表单独缓存 30 分钟，手动刷新绕过。首轮同步中断可显示标注过的部分结果；刷新失败时优先复用同凭据最近 90 天内的完整快照，不把缺页结果写成完整快照。凭据无效时返回错误。巡检和推荐保留最近 10 页的独立缓存，巡检不使用错误回退数据。标星写入成功时更新两份缓存，不截断前台列表。
- 本地统计仅接收固定事件 `saved_search`、`stars_search`（页内搜索）和 `saved_pick`、`stars_pick`（搜索后打开），不含查询、项目名或账号。后续结合实际搜索和打开次数判断能否更容易找回项目；列表打开次数本身不代表满意度。

### 分页、简介、媒体与翻译

- 解析历史、我的收藏/标星、版本发布和消息中心共用 [ui/paging.js](../desktop/ui/paging.js) 的 15 条分页：首屏只渲染前 15 条，底部显示「加载更多 · 已显示 / 总数」。分页按钮进入视口（`IntersectionObserver` + `#scroll` rootMargin 80px）时自动再取一页，也可手动点击；筛选、排序或刷新后回到第一页。列表仍先建立完整匹配集，再切片渲染，不限制页内搜索。收藏页由 40 条一批改为 15 条，消息中心也不会一次挂载最多 200 条；页面销毁时断开观察器。发布接口改为 GitHub/Gitee 最近 30 个公开版本（缓存键同步为 `releases:3:*`），由同一个分页组件每页 15 条懒加载。项目顶部直接显示「创建于」日期（`info.created`，来自 GitHub/Gitee 的 `created_at`），原 pushed 时间仍显示最近推送。文件面板用目录面包屑替换单独的大按钮，可点任意上级/根目录；1.2.1 按反馈移除了「返回上级」按钮。阅读工具栏的「双语对照」使用与「译成中文」/「看原文」相同的 `action` 按钮与 `Columns2` 图标，`aria-pressed` 保持选中态。
- `search` 返回全部已取得的候选、`rankedCount` 和可空的 `next`。模型最多看到 24 条，最多选 8 条置顶；未入选的项目保留原顺序。关键词每页 25 条，语义每个检索词每页 10 条，均按平台计。`search_more` 校验页码和检索词，不接收 URL，不调用模型，失败的平台独立保留页码，按完整平台 ID 追加去重。仅聚合分页次数与耗时。
- 中文简介默认开启，仅在「设置 → 模型与平台」切换。0.7.0 保存其他设置也会写入 `auto_intro=0`，不能据此判断用户是否主动关闭；新版以 `chinese_intros` 独立记录显示与生成偏好。`project_intros` 先复用本机结果，再用快模型批量处理缺失的公开简介；只提交简介和编号，不提交收藏、偏好和历史，独立记录 `intro` 任务用量。接口、模型、项目和内容共同确定缓存键。关闭后显示原文，已排队的批次在发出前复查开关。后台趋势巡检不触发翻译。
- README 默认按可见性加载图片与视频，保持视频暂停；支持手动模式和独立预览。`media.rs` 校验平台、地址、响应大小和媒体标识，禁用任意第三方地址及登录凭据；Gitee 的同仓库 blob 地址转换为 raw，仅接受一次前往 `raw.giteeusercontent.com` 的 HTTPS 跳转，路径必须完全匹配且仅含 `signature` 参数。签名不返回给 WebView，媒体请求不携带登录凭据。媒体缓存仅存在于当前窗口。
- 从 0.7.3 起，主 README 翻译覆盖已加载的全文，不按总块数或 Token 预算拒绝翻译。每次请求最多 8,000 字节正文，优先按行分块，超长行按空白、句末标点或 UTF-8 字符边界拆分；原样保留围栏和缩进代码。分块按原顺序拼接，成功结果按接口、模型和原文缓存 90 天，部分失败可重试。文件下载上限与单次模型请求限制独立于整篇翻译。

## 任务中心与存储

- [maintenance.js](../desktop/ui/maintenance.js) 只聚合各模块当前进行中的任务快照：克隆、附件下载、软件更新下载、README 翻译和「问项目」。入口位于窗口右上角、消息中心铃铛左侧，不占用侧栏导航。任务状态、进度和取消逻辑仍由各模块持有；任务中心不复制任务，也不把任务写入重启会话。各模块通过 `taskCenter.changed()` 通知列表刷新。翻译仍可暂停和继续，其余任务可取消。
- 存储与备份面板由设置页的「存储与备份」页签按需创建（`storageSettings({ invoke, onConversationsCleared })`），任务中心不再承载存储操作。面板读取 SQLite `cache` 和 `research_threads` 的条目数与字节数；缓存卡的垃圾桶图标只清 `cache` + 内存源码索引，问项目对话卡只清 `research_threads` 并通知内存 `clearConversations`，二者互不影响。`storageIconButton` 的首次点击切换标题、`aria-label` 与 `.confirming` 状态，5 秒后自动撤销，第二次点击才调用 `clear_cache` / `clear_research_threads` / `restore_backup` / `delete_backup`。`delete_backup_impl` 先用 `valid_backup_name` / `backup_path` 限定在备份目录内，再删单个文件并返回新概览；`clear_cache_impl` 不再清对话。列表每行有恢复、删除两个图标按钮；「本地备份」标题旁是备份图标按钮。冗长的范围、保留和恢复说明在 `details.pref-note.storage-note` 中；设置页接口、凭据和 DSH 帮助也改为同类可展开说明，默认收起。问项目设置里的「清空问答样本」与 Token 统计页的「清空统计」也改为垃圾桶图标按钮；前者沿用已有确认对话框，后者第一次点击进入 5 秒 `.confirming` 状态。
- [storage.rs](../desktop/src-tauri/src/storage.rs) 使用 SQLite online backup API 在应用数据目录的 `backups/` 创建一致性快照，文件名由本地时间、毫秒和序号组成，只保留最近 7 份。恢复前校验 `PRAGMA quick_check` 和核心表，且要求没有进行中的任务；随后先自动备份当前数据，再恢复所选快照并清理内存索引。备份文件名只接受 `RepoSwell-*.sqlite3`，拒绝路径分隔符和符号链接。备份不包含系统凭据存储中的凭据或前端窗口布局。

## 验证

桌面端按[构建与测试](../desktop/BUILD.md)运行 Rust、界面回归和签名检查。DSH 子进程回归使用本机假 CLI 与模拟事件，不调用模型；软件更新的版本/资产选择、`SHA256SUMS.txt` 校验、下载复用与篡改清理由 `update.rs` 单测和 UI 回归覆盖，真实 GitHub Release 的检查/下载/打开与系统安装另行验收。历史测试数量与时延不是当前保证。
