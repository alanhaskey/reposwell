# RepoSwell 桌面版构建与测试

[使用指南](README.md) · [更新记录](CHANGELOG.md) · [设计说明](../docs/design.md) · [1.4.2 发布说明](../docs/releases/v1.4.2.md) · [1.3.0 发布说明（历史）](../docs/releases/v1.3.0.md) · [1.2.1 发布说明（历史）](../docs/releases/v1.2.1.md) · [1.1.0 发布说明（历史）](../docs/releases/v1.1.0.md) · [1.0.0 发布说明（历史）](../docs/releases/v1.0.0.md)

## 目标平台与工具链

支持 Windows x64（Windows 10/11）、Linux x64（Ubuntu 22.04 基线）与 macOS 12+（Apple Silicon + Intel / Universal）。构建需要 Rust stable、Node.js（只用于安装 Tauri CLI 2.13.1，应用本身没有 Node 运行时或前端构建步骤）与系统 Git。`src-tauri/Cargo.lock` 已入库，测试和构建都传 `--locked`。

| 平台 | 本机构建前置 | GitHub Actions 发布构建 |
| --- | --- | --- |
| Windows x64 | Microsoft C++ Build Tools（Desktop development with C++）、Windows SDK、WebView2 运行时、Rust stable、Node.js | `windows-latest`：`tauri build --bundles nsis`；**只产出 NSIS，不产出 MSI** |
| Linux x64 | 下方 apt 依赖、Rust stable、Node.js、系统 Git | `ubuntu-22.04`：`tauri build --bundles deb,appimage` |
| macOS 12+ | Xcode 命令行工具、Rust stable、Node.js；通用构建还需两个 Rust target；本机 `build.sh` 还需固定 Apple Development 证书 | `macos-latest`：`tauri build --target universal-apple-darwin --bundles dmg`，ad-hoc 签名；另用 `ditto` 生成 ZIP |

- Tauri CLI 固定为 `@tauri-apps/cli@2.13.1`，与 `tauri 2.13.1` 对齐。可全局安装 `npm install -g @tauri-apps/cli@2.13.1`；本机 macOS 的 `build.sh` 会安装到被忽略的 `desktop/.tools/`。
- 应用没有 `beforeBuildCommand`，`frontendDist` 直接指向 `../ui`；不需要构建前端，也不需要 Node 服务。
- 不要提交构建产物、`.env`、证书、数据库或本地工具目录；`dist/`、`src-tauri/target/`、`.tools/`、`.ci/`、`release-assets/` 均被忽略。
- 仓库根目录的 [LICENSE](../LICENSE) 为 MIT License（Copyright (c) 2026 alanhaskey）；`src-tauri/Cargo.toml` 声明 MIT 许可与项目元数据，`src-tauri/tauri.conf.json` 写入版权与简介。随包第三方许可（`ui/LUCIDE-LICENSE.txt`、`ui/MARKDOWN-IT-LICENSE.txt`）保留。

## 本地构建

### 三平台通用：Rust 测试

在 `desktop/` 下：

```sh
# macOS 本机若使用 .tools 里的 Rust/Node 工具链：
source ./env.sh
cargo test --manifest-path src-tauri/Cargo.toml --release --locked
```

- `anonymous_project_index` 等联网回归：`cargo test --manifest-path src-tauri/Cargo.toml --locked --release -- --ignored --nocapture --test-threads=1`（匿名读取公开 GitHub/Gitee，不使用已保存凭据或真实模型）。
- `clone_repo::` 回归覆盖真实本机 Git 分支与进度、停滞连接取消、并发目录冲突和最终原子发布；macOS 还覆盖 AppKit 回调块与目录 URL 转换。使用临时仓库和回环服务，不弹系统面板。人工验收需在三平台分别选择带空格和中文的临时目录，确认能开始克隆；再打开选择器取消，核对上次目录不变。切换页签后用顶部「克隆任务」检查阶段、取消和重试。
- 下载中断回归用本机回环服务和临时目录，不读写用户的下载目录；macOS 验证 quarantine 属性，Windows 验证 `Zone.Identifier` 来源标记。
- `./insights.sh` 只读取 macOS 数据目录中的桌面库聚合；Windows/Linux 暂无对应脚本。不要用模拟数据推断真实收益。

### Windows x64（PowerShell）

需要 Microsoft C++ Build Tools、Windows SDK、WebView2 运行时和 Rust MSVC 工具链；Git 仅克隆功能运行时需要。在 `desktop/` 下：

```powershell
cargo test --manifest-path src-tauri/Cargo.toml --release --locked
npm install --global @tauri-apps/cli@2.13.1
# PowerShell 7 会把单独的 -- 吞掉；用 cmd 包一层保留 `-- --locked`
cmd /c "tauri build --bundles nsis -- --locked"
# 产物：src-tauri/target/release/bundle/nsis/RepoSwell_1.4.2_x64-setup.exe
```

- 当前 Windows 只配置 NSIS 安装包（当前用户安装，语言为简体中文/English），不配置 MSI；不要运行或宣传 `--bundles msi`。
- NSIS 工具由 Tauri CLI 在首次构建时获取/缓存；WebView2 使用默认 `downloadBootstrapper`，缺少运行时的安装包会联网安装。
- 本地构建没有代码签名，SmartScreen 与 Windows 11 智能应用控制可能拦截；见[签名与分发限制](#签名与分发限制)。

### Linux x64

Ubuntu 22.04 是 Tauri 2 的基线（提供 WebKitGTK 4.1；不要在更新的基线上构建对外分发的 AppImage，否则可能要求更新的 glibc）。先在 Ubuntu 22.04 安装：

```sh
sudo apt-get update
sudo apt-get install -y \
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
  patchelf xdg-utils libxdo-dev libssl-dev build-essential \
  curl wget file pkg-config libdbus-1-dev
```

在 `desktop/` 下：

```sh
cargo test --manifest-path src-tauri/Cargo.toml --release --locked
npm install --global @tauri-apps/cli@2.13.1
tauri build --bundles deb,appimage -- --locked
# 产物：src-tauri/target/release/bundle/deb/*.deb
#       src-tauri/target/release/bundle/appimage/*.AppImage
```

- `libssl-dev` 供 `reqwest` 的 native-tls/OpenSSL 使用；`libdbus-1-dev` 供 keyring 的 Secret Service 支持使用；`libayatana-appindicator3-dev` 供托盘图标使用。
- 本地构建未签名；AppImage 运行时若缺少 FUSE，安装 `libfuse2` 或使用 deb。Linux 无 Secret Service 时不能保存密钥；无托盘时关闭窗口直接退出。

### macOS 本机预览

需要 Xcode 命令行工具、Rust stable、Node.js、两个 Rust target，以及本机固定并有效的 Apple Development 证书：

```sh
cd desktop
source ./env.sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
cargo test --manifest-path src-tauri/Cargo.toml --release --locked
./build.sh
```

`./build.sh` 现在执行 universal 构建：使用 `--target universal-apple-darwin --bundles app`，输出 `dist/RepoSwell.app` 与 `dist/RepoSwell-macOS-universal.zip`；**旧的 `RepoSwell-macOS-arm64.zip` 不再生成**。脚本会：

- 要求本机存在固定（或唯一有效）的 Apple Development 证书，并只把公开证书指纹记录到 `.tools/reposwell-signing.sha1`；固定证书不可用时不改签、直接中止。存在多个证书或需轮换时，运行 `security find-identity -v -p codesigning` 确认后，把 40 位大写十六进制指纹写入该文件；不要提交该文件或开发者证书。
- 校验应用标识 `local.ga.github-assistant.preview`、证书指纹、`codesign --verify --deep --strict`，并校验 `lipo -archs` 同时含 `arm64` 与 `x86_64`、Info.plist 版本与应用名、ZIP 完整性。
- 将完整签名包移入 `dist/`，不会安装到「应用程序」，也不会合并旧文件；测试包不要放进 `dist/`。

**这个本机预览构建不是 GitHub Release 的 macOS 资产**：它使用 Apple Development 签名，未公证；CI 的 macOS Release 构建使用 ad-hoc 签名、未公证，两者签名身份不同。发布资产以 GitHub Actions 为准（见下文）。

`bash test/signing.sh "前一版.app" "新版.app"` 只适用于 macOS，用于验证两个不同 Apple Development 构建的签名身份能相互匹配；不启动应用、不读用户凭据，不能代替用户在系统弹窗里授权。

## 界面回归

在 `desktop/` 下运行（需要可被 `require` 找到的 Playwright 和 Chrome）：

```sh
NODE_PATH=/path/to/node_modules node test/ui.cjs
NODE_PATH=/path/to/node_modules node test/ui-platform.cjs
# CI 使用 Playwright 1.66.1 + Chromium：
NODE_PATH=/path/to/node_modules PLAYWRIGHT_CHANNEL=chromium node test/ui.cjs
NODE_PATH=/path/to/node_modules PLAYWRIGHT_CHANNEL=chromium node test/ui-update.cjs
```

- `test/ui.cjs` 从 `ui/` 读取静态文件，拦截网络并模拟 IPC，不读用户库或钥匙串，不请求模型。可设置 `SNAP_DIR` 输出模拟场景截图，或 `TEST_MOVIE` 指向本地小型 MP4 样本以覆盖视频解码。
- `test/ui-platform.cjs` 覆盖 macOS 默认回归，以及 Windows/Linux 的 Ctrl 快捷键、无 macOS 文案、窗口留白、媒体 Ctrl+W、通知/凭据/下载文案、只读打印视图与 `afterprint` 清理、880×580 适配。
- `test/ui-update.cjs` 覆盖「设置 → 软件更新」页签的检查、下载、校验与打开等界面流程；需与 UI 回归一起运行。
- 重点回归仍包括：下载动画、并发取消与重试、问答样本确认、撤销与清空、无引用自动补查、项目分阶段展示、研究侧栏与引用、跨分支切换、译文进度与会话恢复、收藏与标星页内搜索、版本号和关于面板调用、双平台手动验证、搜索分页与去重、自动媒体开关和缩放、中文简介、核验结果乱序、否定与缺失线索、许可及活跃度筛选、双平台搜索、同名仓库隔离、跨页签草稿、文件预览、消息定位与返回、连续搜索的乱序返回、单项后台打开、加载与错误状态、用量明细与手动查余额、阅读位置、证据定位、窄窗与深浅主题、模拟通知授权与拒绝、未读状态、软件更新检查/下载/取消和版本跳转。
- 真实体验要等新样本后用 `./insights.sh`（仅 macOS）观察搜索后选择、后台首次查看与未读关闭等聚合，不能把模拟耗时或次数当作真实收益。

## 版本与发布元数据

- **唯一版本来源**是 `src-tauri/Cargo.toml` 的 `package.version`。`tauri.conf.json` 不写 `version`（现有测试断言它缺省继承 Cargo 版本），也不要在 UI、构建脚本或文档里复制一份版本号。`Cargo.lock` 根包版本和 `CHANGELOG.md` 必须同步。
- 改版本后运行 `cargo check --manifest-path src-tauri/Cargo.toml` 更新 `Cargo.lock`，再用 `cargo test --manifest-path src-tauri/Cargo.toml --release --locked` 验证锁定文件。`release.yml` 的 `prepare` 会拒绝 tag 与 Cargo 版本不一致或 `CHANGELOG.md` 缺少对应版本段的运行；`Cargo.lock` 未同步会在带 `--locked` 的测试/构建中失败。
- `CHANGELOG.md` 顶部使用 `## 1.4.2 · YYYY-MM-DD` 格式（`prepare` 用 `^## 1\.4\.2([[:space:]]|$)` 检查）；发布说明放 `docs/releases/v1.4.2.md`；tag 为 `v1.4.2`。

## CI：`.github/workflows/ci.yml`

- 触发：`push` 到 `main`、`pull_request`、`workflow_dispatch`；`permissions: contents: read`；并发按 ref 取消旧运行。
- `rust-tests`：Windows `windows-latest`、Linux `ubuntu-22.04`、macOS `macos-15-intel`（Intel x64，只跑 runner 宿主架构）运行 `cargo test --manifest-path src-tauri/Cargo.toml --release --locked`，Linux 安装与 release 相同的 apt 依赖。
- `ui-tests`：Ubuntu 22.04、Node 22；安装 Playwright 1.66.1 与 Chromium（`PLAYWRIGHT_CHANNEL=chromium`），运行 `node test/ui.cjs`、`node test/ui-platform.cjs` 与 `node test/ui-update.cjs`。
- CI 不构建安装包；bundle 配置、图标、NSIS/deb/AppImage/DMG 只在 release 分支/tag 的实际构建中验证。macOS CI 测试只覆盖 runner 宿主架构（现为 Intel x64）；arm64 与 universal 由 release 构建验证。
- **为什么 macOS CI 不用 `macos-latest`**：GitHub 托管 `macos-latest` 目前解析为 `macos-26-arm64`，其 arm64 池容量受限时会排队 15 分钟后被取消（`The job was not acquired by Runner of type hosted even after multiple attempts`，步骤数为 0）。主 CI 固定独立的 `macos-15-intel` 池；release 的 macOS 构建仍用 `macos-latest`（arm64）同时验证 arm64 与 universal。

## 发布：`.github/workflows/release.yml`

发布工作流只由 **push** 触发（`v*` tag，或 `release/**` 分支），**不支持 `workflow_dispatch`**；`permissions: contents: write`，使用内置 `GITHUB_TOKEN`。若出现权限错误，请检查仓库 **Settings → Actions → General → Workflow permissions** 是否允许 read/write。

`prepare` job 会从 `GITHUB_REF_NAME` 推导 tag 与平台：tag 触发三平台；`release/v1.4.2-windows`、`release/v1.4.2-linux`、`release/v1.4.2-macos` 分别只构建对应平台。它还会校验 tag 等于 `v<Cargo 版本>`、`CHANGELOG.md` 存在 `## 1.4.2` 段，然后由各平台 job 运行 Rust 测试并构建、暂存资产、上传 workflow artifacts。

`concurrency` 以仓库为单位串行化发布，因此同一版本的分支/tag 运行不会相互覆盖，不同版本的发布也会排队等待前一轮结束。

**已公开 Release 的幂等跳过**：当 tag 触发 `prepare` 且该 tag 的 Release 已公开发布（`isDraft=false` 且 `isPrerelease=false`），并已包含 6 个预期资产——`RepoSwell-<版本>-windows-x64-setup.exe`、`...-linux-x64.deb`、`...-linux-x64.AppImage`、`...-macOS-universal.dmg`、`...-macOS-universal.zip` 与 `SHA256SUMS.txt`——时，输出 `skip=true` 且 `platforms=none`，三平台构建与 release 汇总 job 全部跳过。这样 staged 分支发布完成后，即使 tag 事件再次触发，也不会重建或覆盖已发布资产。资产不齐、仍是草稿/prerelease 时不会 skip，按正常流程构建。

**更新检查只认正式 Release**：应用读取 GitHub `/releases/latest`。1.4.2 必须作为非 draft、非 prerelease 的公开 Release 发布，否则「设置 → 软件更新」不会发现它；草稿与 prerelease 不参与更新检查。

| 环节 | 触发 | 产物 | Release 行为 |
| --- | --- | --- | --- |
| Windows 首发 | push `release/v1.4.2-windows` | `RepoSwell-1.4.2-windows-x64-setup.exe` | 创建/更新 **draft**，不自动发布 |
| Linux 追加 | push `release/v1.4.2-linux` | `RepoSwell-1.4.2-linux-x64.deb`、`RepoSwell-1.4.2-linux-x64.AppImage` | 向同一 draft 追加资产并重算 `SHA256SUMS.txt`，不自动发布 |
| macOS 追加 | push `release/v1.4.2-macos` | `RepoSwell-1.4.2-macOS-universal.dmg`、`RepoSwell-1.4.2-macOS-universal.zip` | 向同一 draft 追加资产并重算校验，不自动发布 |
| 1.4.2 正式发布 | 三个平台分支完成并验收后，人工执行 `gh release edit v1.4.2 --draft=false` | 沿用 draft 中已有资产 | 取消 draft、正式发布（需要 `contents: write`） |
| 已发布 Release 的 tag 事件 | push tag `v1.4.2`（该 Release 已正式公开且 6 个预期资产齐全） | 不重建 | `prepare` 输出 `skip=true`、`platforms=none`；构建与 release job 跳过 |
| tag 直接触发自动发布（Release 不存在或仍为 draft） | 直接 push tag，例如 `v1.5.0`（未先通过 release 分支发布） | 三平台全部重新构建并更新资产 | 三平台全部成功时自动 `--draft=false`；任一失败保留 draft |

- Release 标题为 `RepoSwell <版本> · 仓潮`；说明优先取 `docs/releases/<tag>.md`，否则从 `CHANGELOG.md` 对应版本段生成。当前 1.4.2 说明为 [docs/releases/v1.4.2.md](../docs/releases/v1.4.2.md)，[1.3.0 说明](../docs/releases/v1.3.0.md)、[1.2.1 说明](../docs/releases/v1.2.1.md)、[1.1.0 说明](../docs/releases/v1.1.0.md) 与 [1.0.0 说明](../docs/releases/v1.0.0.md) 保留历史。
- Windows 构建在暂存前会做一次**非阻断 smoke**：`/S` 静默安装 NSIS，并启动应用 15 秒确认没有立即退出（`continue-on-error: true`）。它不能替代干净 Windows 10/11 虚拟机的安装、核心功能、打印与卸载验收，也不检查代码签名。
- **1.4.2 采用“release 分支建 draft → 三平台依次追加 → 人工发布”**：验收完成后由维护者执行 `gh release edit v1.4.2 --draft=false`（或在 GitHub Release 页面取消 Draft）。**不要依赖“最后再 push `v1.4.2` tag 自动发布”**：draft 创建后 tag 可能已经存在，同一 tag 再 push 不能可靠触发 `on: push tags`。tag 直接触发三平台构建并自动发布只保留给未来“一版三平台同时构建”的路径；已发布且资产齐全的 Release 的 tag 事件会走上面的 `skip=true`，不会重建。
- 三个平台的 release 分支与最终 tag 应指向**同一个提交**（分支触发建 draft 时使用 `$GITHUB_SHA` 作为 target commitish；tag 已存在时发布使用该 tag）。不要移动或复用已发布的 tag。
- 脚本会从 draft 重新下载已有的 `RepoSwell-*` 资产，连同本轮资产重算 `SHA256SUMS.txt` 后上传；因此不要手动删除或改名 Release 资产，以免校验清单不完整。如果某轮下载失败，先修复再重跑，不要只看最后打印的清单。
- 1.4.2 推荐顺序：完成版本/CHANGELOG → 推送 `release/v1.4.2-windows` 并验收 Windows 安装包 → 推送 `release/v1.4.2-linux`、`release/v1.4.2-macos` 并验收 → 确认三个分支与 `v1.4.2` 指向同一提交（draft 创建后 tag 可能已经存在；若已存在不要重复推送或移动它，若尚未存在则创建并推送指向同一提交的 tag，它只作版本标记）→ 人工执行 `gh release edit v1.4.2 --draft=false` 发布 → 检查公开 Release 的资产、说明与 `SHA256SUMS.txt`。1.4.2 不依赖 tag push 触发发布；若发布后仍出现该 tag 的 push 事件，`prepare` 因已公开且 6 个资产齐全而 `skip=true`，不会重建或覆盖。
- 发布前不要写“已发布成功”；以 GitHub Release 实际状态为准。发布说明为中文；可附英文摘要、资产表、未签名说明和校验命令。

## 签名与分发限制

- **Windows**：仓库没有配置 Windows 代码签名证书。安装包未签名，SmartScreen 可能提示“Windows 已保护你的电脑”，Windows 11 智能应用控制可能直接阻止未签名应用（无法单应用放行）。首版按未签名发布并在说明中提示；正式签名需外部 OV/EV 代码签名证书或 Azure Artifact Signing 等凭据，在 CI 导入证书或配置 `bundle.windows.signCommand` 后重新发布。不要使用自签证书冒充可信签名。
- **macOS**：本地 `build.sh` 使用 Apple Development 签名（仅本机预览）；CI release 使用 ad-hoc 签名（`APPLE_SIGNING_IDENTITY: '-'`），**没有 Developer ID Application 证书，也未公证**。Gatekeeper 会拦截下载后的应用，需用户按系统提示到“系统设置 → 隐私与安全性”允许打开。正式分发需要付费 Apple Developer Program 的 Developer ID Application 证书与公证凭据（如 `APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY`、`APPLE_ID`/`APPLE_PASSWORD`/`APPLE_TEAM_ID` 或 App Store Connect API key）；这些凭据不在仓库中。
- **Linux**：deb/AppImage 常规未签名；可选对 `SHA256SUMS.txt` 另行 GPG 签名。通知、托盘与 Secret Service 凭据存储依赖桌面环境。
- **软件更新（1.1.0 起）**：1.3.0 起每次启动默认自动检查一次 GitHub 官方仓库的正式 Release（界面就绪后非阻塞触发，失败保持安静；发现新版本显示轻提示和设置入口标记）；也可在「设置 → 软件更新」页签按需检查、下载并打开官方 Release 的更新包（打开页签复用 6 小时缓存，手动「检查更新」强制刷新）。**没有 `tauri-plugin-updater`、不生成 `latest.json`、不配置 Tauri updater 签名密钥**。不会自动下载、自动安装、自动退出 RepoSwell，也不在后台定时轮询；只接受 `alanhaskey/reposwell` 的正式 Release，下载必须通过同 Release 的 `SHA256SUMS.txt` 校验当前平台资产的唯一 SHA-256（GitHub 资产 `digest` 有值时也须一致），更新包存于应用数据目录 `updates/<版本>/`，打开前重新校验。更新包同样未使用发行证书签名、macOS 为 ad-hoc 且未公证；1.0.0 用户需手动安装 1.1.0 或更新版本一次。
- 每次发布前请确认以上限制在对应 [1.4.2 发布说明](../docs/releases/v1.4.2.md)、README 与 Release 正文中一致，不夸大“已签名”“已公证”或“自动更新”。[1.3.0 发布说明](../docs/releases/v1.3.0.md)、[1.2.1 发布说明](../docs/releases/v1.2.1.md)、[1.1.0 发布说明](../docs/releases/v1.1.0.md) 与 [1.0.0 发布说明](../docs/releases/v1.0.0.md) 保留为历史。

## 发布前校验

发布 workflow 会生成 `SHA256SUMS.txt`；发布前在干净环境核对：

```sh
# Linux（只校验已下载文件；SHA256SUMS.txt 含其它平台文件）
sha256sum -c --ignore-missing SHA256SUMS.txt
# macOS
shasum -a 256 -c --ignore-missing SHA256SUMS.txt
```

```powershell
# Windows PowerShell：与 SHA256SUMS.txt 中同名行比对
Get-FileHash .\RepoSwell-1.4.2-windows-x64-setup.exe -Algorithm SHA256
Get-AuthenticodeSignature .\RepoSwell-1.4.2-windows-x64-setup.exe   # 未签名时 Status 应为 NotSigned
```

- macOS：`lipo -archs RepoSwell.app/Contents/MacOS/reposwell` 应含 `arm64` 与 `x86_64`；CI 还会执行 `codesign --verify --deep --strict`；ad-hoc 未公证时 `spctl` 拒绝属预期。
- Linux：`dpkg-deb -I <deb>` 检查包信息；给 AppImage `chmod +x` 后运行；确认依赖的桌面服务可用。
- 在干净 Windows 10/11 x64 虚拟机分别测试 NSIS 安装、启动、版本号、克隆/Git、搜索与问项目、导出 PDF（系统打印对话框→另存为 PDF）和卸载；不覆盖本机已安装的版本，除非用户要求更新。
- 软件更新：单测覆盖版本比较、平台资产选择、官方 URL/名称过滤、清单唯一 SHA-256 与冲突/缺失拒绝、下载复用与篡改拒绝、已下载文件的版本/路径/大小/SHA-256 复核与篡改清理；UI 回归覆盖检查、下载、取消与打开等流程。真实 GitHub Release 的端到端检查/下载/打开仍需在各平台手工验收，不能用本地 `fixture_port` 测试替代。
- Windows 自定义标题栏：目前只有模拟 Windows 的 UI 回归覆盖，未在 Windows 实机验证；发布 workflow 的 Windows 非阻断 smoke 仅验证 NSIS 静默安装与启动 15 秒，不等同实机验收。发布前建议在 Windows 10/11 实机检查拖动、最大化/还原与关闭，不要写成已人工实机验收。
- 1.4.2 验证记录：本机 macOS `cargo test --release --locked` 为 142 passed / 15 ignored；三套 UI 回归（`ui.cjs`、`ui-platform.cjs`、`ui-update.cjs`）在 1.4.2 代码上全部通过（`ui.cjs` 现含 Issues 过滤 / 翻译 / toolbar-only 双语 / shared loading 场景）。发布工作流在三平台构建前运行各自的 `cargo test --release --locked`；Windows runner 的 1.4.2 计数以 release 构建为准，不预填。以上自动检查不构成三平台人工全量验收；Windows 自定义标题栏仍只有模拟 Windows 的 UI 回归与 CI 启动 smoke，未做 Windows 实机人工验收。
- 只提交源码、图标、依赖锁文件、测试和文档；不要分发 `.tools`、`.ci`、`target`、`dist`、`release-assets`、`.env`、证书或数据库。

## 代码导航

| 目录或文件 | 职责 |
| --- | --- |
| `src-tauri/src/main.rs`、`platform.rs` | Tauri 命令、平台入口、窗口/托盘与关闭行为、外部链接、Git/可执行文件路径、平台可执行文件启动 |
| `menu.rs`、`native.rs`、`about.m`、`notifications.m`、`report.m` | macOS 原生菜单、关于面板、通知、PDF 导出与目录选择 |
| `native_portable.rs`、`clone_repo/picker_portable.rs` | Windows/Linux 的系统通知、托盘、关于对话框、目录选择 |
| `opening.rs`、`jobs.rs`、`research.rs`、`research/` | 同项目并发合并、前后台调度、任务取消、公开源码定位与引用验证 |
| `research/dsh.rs` | 可选 DSH headless 引擎、只读快照与引用复核 |
| `research/codex.rs` | 可选 Codex CLI 引擎、只读快照、会话续接与引用复核 |
| `research/repo_tool.rs` | 大仓库的只读 MCP 工具：列目录、按路径/内容搜索、按行或并发批量读取固定提交源码、Contents 懒加载 |
| `ui/session.js`、`ui/reading.js`、`ui/research.js` | 工作区恢复、渐进式双语阅读、问项目侧栏 |
| `src-tauri/src/clone_repo.rs`、`clone_repo/`、`ui/cloning.js` | 目录选择器、Git 子进程、进度解析与克隆任务列表 |
| `provider.rs`（作者公开仓库与克隆来源）、`github.rs`、`github/stars.rs`、`gitee.rs`、`account.rs` | 平台和项目标识、联合搜索、标星同步、仓库数据、账号验证 |
| `model.rs`、`intros.rs`、`translate.rs`、`evidence.rs`、`taste.rs` | 解读、语义检索、中文简介、分块翻译、核验、推荐 |
| `store.rs`、`store/notices.rs`、`store/samples.rs`、`store/threads.rs`、`watch.rs` | 本地设置与系统凭据、缓存、统计、问项目对话、巡检与消息中心 |
| `storage.rs`、`ui/maintenance.js`、`ui/taskcenter.css` | 设置页的存储概览与清理、SQLite 备份恢复、后台任务中心 |
| `update.rs`、`ui/updates.js`、`jobs.rs`、`download.rs` | 1.1.0 起检查更新、平台资产选择、`SHA256SUMS.txt` 校验、更新包下载/记录/打开；复用下载任务与取消；统计聚合事件 |
| `report.rs`、`ui/report.js`、`ui/print.css`、`ui/os.js` | 导出数据与 macOS 原生导出；Windows/Linux 只读打印视图；平台差异文案与快捷键 |
| `ui/` | 内嵌 WebView 界面，只通过 IPC 使用 Rust 服务 |
| `test/` | 模拟界面（`ui.cjs`）、平台 UI 回归（`ui-platform.cjs`）、软件更新 UI 回归（`ui-update.cjs`）、跨构建签名校验（`signing.sh`，仅 macOS） |

图标授权见 `ui/LUCIDE-LICENSE.txt`。Markdown 使用随包内嵌的 markdown-it 15.1.0（npm 发布包 `dist/browser/markdown-it.esm.min.mjs` 原样保存为 `ui/markdownit.js`，许可见 `ui/MARKDOWN-IT-LICENSE.txt`）。解析内容先放入不挂载的 template，仅复制白名单结构和文本，不把原始 HTML 插入页面。
