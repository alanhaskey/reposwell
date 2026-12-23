# RepoSwell 桌面版构建与测试

[使用指南](README.md) · [更新记录](CHANGELOG.md) · [设计说明](../docs/design.md)

## 从源码构建

需要 Apple Silicon Mac、Xcode 命令行工具、有效的 Apple Development 签名身份、Rust stable 与 npm（仅用于获取构建 CLI）。从 `desktop/` 运行：

```sh
source ./env.sh
cargo test --manifest-path src-tauri/Cargo.toml --release --locked
./build.sh
# 可选：联网匿名读取公开 GitHub、Gitee 与联合检索
# cargo test --manifest-path src-tauri/Cargo.toml --locked --release -- --ignored --nocapture --test-threads=1
```

本机工作区的 Rust 工具链安装于忽略目录 `.tools/`，不改全局 shell 配置。新环境也可使用自己的 Rust 工具链。构建只更新 `dist/RepoSwell.app` 和 `dist/RepoSwell-macOS-arm64.zip`，不会安装到「应用程序」。发布前需单独处理 Developer ID 和公证。

`./build.sh` 首次构建选择本机唯一有效的 Apple Development 证书，签名验证成功后只在 `.tools/reposwell-signing.sha1` 记录公开证书指纹。存在多个证书或需显式轮换时，运行 `security find-identity -v -p codesigning`，确认所选证书后将其 40 位大写十六进制指纹单独写入该文件。固定证书不可用时构建中止，不自动改签。不要将该文件或开发者证书提交到仓库。

使用 `bash test/signing.sh "前一版.app" "新版.app"` 验证两个不同构建的签名身份能相互匹配（从 0.7.2 起）。测试不启动应用，不读用户凭据；它无法代替用户在系统弹窗里授权。

`cargo test --manifest-path src-tauri/Cargo.toml --release --locked anonymous_project_index -- --ignored --nocapture` 可单独验证公开源码索引的联网构建与复用，不使用已保存凭据或真实模型。下载中断回归用本机回环服务和临时目录，不读写用户的下载目录。

`cargo test --manifest-path src-tauri/Cargo.toml --release --locked clone_repo::` 单独验证 macOS 原生回调块和目录 URL 转换、真实本机 Git 分支与进度、停滞连接取消、并发目录冲突。使用临时仓库和回环服务，不弹系统面板。人工验收需在 Mac 上选择带空格和中文的临时目录，确认能开始克隆；再打开选择器取消，核对上次目录不变。切换页签后用顶部「克隆任务」检查阶段、取消和重试。

## 界面回归

在 `desktop/` 下运行 `node test/ui.cjs`（需要开发机上的 Chrome 和可由 `require` 找到的 Playwright，可用 `NODE_PATH` 指向现有安装）。测试只从 `ui/` 读取静态文件，拦截网络并模拟 IPC，不读用户库或钥匙串，不请求模型。可设置 `SNAP_DIR` 输出模拟场景截图，或设置 `TEST_MOVIE` 指向本地小型 MP4 样本以覆盖视频解码。重点回归下载动画、并发取消与重试、问答样本确认、撤销与清空、无引用自动补查、项目分阶段展示、研究侧栏与引用、跨分支切换、译文进度与会话恢复、收藏与标星页内搜索、版本号和关于面板调用、双平台手动验证、搜索分页与去重、自动媒体开关和缩放、中文简介、核验结果乱序、否定与缺失线索、许可及活跃度筛选、双平台搜索、同名仓库隔离、跨页签草稿、文件预览、消息定位与返回、连续搜索的乱序返回、单项后台打开、加载与错误状态、用量明细与手动查余额、阅读位置、证据定位、窄窗与深浅主题、模拟通知授权与拒绝、未读状态和版本跳转。真实体验要等新样本后用 `./insights.sh` 观察搜索后选择、后台首次查看与未读关闭等聚合，不能把模拟耗时或次数当作真实收益。

## 发版检查

1. 在 `src-tauri/Cargo.toml` 更新 `package.version`，用 `cargo check --manifest-path src-tauri/Cargo.toml` 同步 `Cargo.lock`。不要给 `productName` 加版本，也不要在 Tauri 配置、UI 或启动路径重复写版本。更新 [CHANGELOG.md](CHANGELOG.md)。
2. 运行 Rust 和界面回归，再运行 `./build.sh`。脚本核对签名、应用名、版本和 ZIP，将完整的签名包从 `target` 移入 `dist`，不与旧文件合并。测试包不要放在 `dist`。
3. 对比已安装版本和新版的签名，检查「关于 RepoSwell」和设置页的版本一致。除了用户明确要求安装的情况，不替换已安装的版本。
4. 只提交源码、图标、依赖锁文件、测试和文档。不要分发 `.tools`、`target`、`.env`、证书或数据库。`./insights.sh` 只查看本机汇总；模拟回归不代表实际使用收益。

## 代码导航

| 目录或文件 | 职责 |
| --- | --- |
| `src-tauri/src/main.rs`、`menu.rs`、`about.m` | Tauri 命令、菜单和原生关于面板 |
| `opening.rs`、`jobs.rs`、`research.rs`、`research/` | 同项目并发合并、前后台调度、任务取消、公开源码定位与引用验证 |
| `research/dsh.rs` | 可选 DSH headless 引擎、只读快照与引用复核 |
| `research/codex.rs` | 可选 Codex CLI 引擎、只读快照、会话续接与引用复核 |
| `research/repo_tool.rs` | 大仓库的只读 MCP 工具：列目录、按路径/内容搜索、按行或并发批量读取固定提交源码、Contents 懒加载 |
| `ui/session.js`、`ui/reading.js`、`ui/research.js` | 工作区恢复、渐进式双语阅读、问项目侧栏 |
| `src-tauri/src/clone_repo.rs`、`clone_repo/`、`ui/cloning.js` | 目录选择器、Git 子进程、进度解析与克隆任务列表 |
| `provider.rs`（作者公开仓库与克隆来源）、`github.rs`、`github/stars.rs`、`gitee.rs`、`account.rs` | 平台和项目标识、联合搜索、标星同步、仓库数据、账号验证 |
| `model.rs`、`intros.rs`、`translate.rs`、`evidence.rs`、`taste.rs` | 解读、语义检索、中文简介、分块翻译、核验、推荐 |
| `store.rs`、`store/notices.rs`、`store/samples.rs`、`store/threads.rs`、`watch.rs` | 本地设置和凭据、缓存、统计、问项目对话、巡检与消息中心 |
| `storage.rs`、`ui/maintenance.js`、`ui/taskcenter.css` | 设置页的存储概览与清理、SQLite 备份恢复，以及后台任务中心 |
| `native.rs`、`notifications.m`、`report.rs`、`report.m` | macOS 接口、通知与 PDF 导出 |
| `ui/` | 内嵌 WebView 界面，只通过 IPC 使用 Rust 服务 |
| `test/` | 模拟界面、跨构建签名校验 |

图标授权见 `ui/LUCIDE-LICENSE.txt`。Markdown 使用随包内嵌的 markdown-it 15.1.0（npm 发布包 `dist/browser/markdown-it.esm.min.mjs` 原样保存为 `ui/markdownit.js`，许可见 `ui/MARKDOWN-IT-LICENSE.txt`）。解析内容先放入不挂载的 template，仅复制白名单结构和文本，不把原始 HTML 插入页面。
