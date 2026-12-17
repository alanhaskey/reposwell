# RepoSwell · 仓潮

用中文描述需求，发现、比较并追踪开源项目。桌面版可搜索 GitHub 和 Gitee，Web 版、CLI 与 MCP 继续使用 GitHub。

| 入口 | 如何启动 | 范围 |
| --- | --- | --- |
| [macOS 桌面版](desktop/README.md) | 打开 `desktop/dist/RepoSwell.app`，或[从源码构建](desktop/BUILD.md) | Apple Silicon，GitHub + Gitee，原生通知，不依赖 Web 服务 |
| [Web 版](#启动-web-版) | `pnpm dev` | GitHub，浏览器工作区 |
| [命令行](#命令行) / [MCP](docs/mcp.md) | `pnpm ga` / 按接入文档配置 | 与 Web 版共用本机数据 |

桌面版的版本号见「设置 → 关于 RepoSwell」，更新内容见[桌面版更新记录](desktop/CHANGELOG.md)。桌面版独立保存数据库和凭据。下文仅介绍 Web 版、CLI 和 MCP，保留原有 `ga` 命令与配置名。

## 启动 Web 版

```bash
# 在项目根目录运行
pnpm install   # 首次；之后不用重复
pnpm dev       # 启动服务（等价于 node packages/server/src/index.ts）
```

打开 **http://127.0.0.1:8787**。

首次运行前把 `.env.example` 复制成 `.env` 并填两项：

```dotenv
GITHUB_TOKEN=ghp_...        # 只读公开数据即可；标星/巡检建议配，否则匿名配额 60 次/小时
DEEPSEEK_API_KEY=sk-...     # 不填则只有客观档案，没有中文解析
```

> 这两项也可以在网页**设置**里配置（齿轮图标），界面里的值优先于 `.env`，改完即时生效不用重启。

服务常驻后会自己干活：日榜每 2 小时、周榜每 6 小时抓一次，标星/收藏每 6 小时巡检一次，
每天跑一次数据清理。不想跑可以 `GA_SCHEDULER=off` 启动。

## 不知道项目名，怎么找？

在顶部输入「我想找一个开源工具，能把几段视频剪到一起、加字幕，最好离线运行」，按回车或点 **语义搜索**。不用先翻译成英文。查看中文匹配理由、原文摘录和许可证，再点感兴趣的仓库解析。打开一个项目后，重新聚焦空搜索框可返回最近一次语义结果（5 分钟内）。

- **知道关键词**：直接输入 `ffmpeg`、`topic:video-editor` 等，或点「仅搜原词」。普通补全不调用模型。
- **知道仓库名**：输入 `owner/repo` 或 GitHub 地址，回车直达。
- **语义搜索**：使用已配置的快模型（没有则用主模型），提交一次最多调用模型两次。需求会发送给模型，检索词会发送给 GitHub。模型未配置或改写失败时按原词搜索并提示。请勿输入私密信息。

搜索只筛选公开仓库，不等于逐一验证功能或开源许可。没有明确依据的条件需要进入项目进一步确认。

## 同时看几个项目

点项目名直接打开解析页签；同一个仓库再次点击会切回已有页签。想一次挑几个时，点搜索结果右侧的 **后台打开**，搜索列表会留在原处。每次后台打开都会开始解析，可能消耗模型额度。

- 点顶部仓库名切换，切换本身不重新解析。各页签保留阅读位置、文件树、README 原文或译文、JSON 视图。
- 点 `×` 关闭页签，不影响收藏和解析记录。刷新网页保留页签名称和顺序，仅加载当前项目。

## 使用统计

「设置 → 使用统计」显示近 7 或 30 天与前一时段的使用次数和耗时，可暂停、清空。新增统计只在本机按天汇总，保留 90 天，不保存输入内容、仓库名或设备标识。旧的累计视图数单列；「懂我」所需的按仓库行为和模型用量独立存储。

项目目录下运行 `pnpm insights` 或 `pnpm insights 30` 可只读查看汇总，无需启动网页。统计不自动上传给助手，也不会自动修改代码。

## 命令行

```bash
pnpm ga analyze honojs/hono            # 中文解析
pnpm ga analyze honojs/hono --json     # 完整 RepoView（profile + brief + readme 导读）
pnpm ga analyze honojs/hono --force    # 忽略缓存强制重解析
pnpm ga analyze honojs/hono --mock     # 模拟模型，抓取仍访问 GitHub
```

## 接入 Agent

RepoSwell 的 Web 版提供 MCP 服务，Claude Code / Cursor 可以直接查你的技术判断：

```json
{
  "mcpServers": {
    "reposwell": {
      "command": "node",
      "args": ["/path/to/RepoSwell/packages/mcp/src/index.ts"],
      "env": { "GA_DB_PATH": "/path/to/RepoSwell/data/ga.db" }
    }
  }
}
```

工具：`ga_analyze` / `ga_search` / `ga_taste` / `ga_recommend` / `ga_compare` / `ga_trending`。
详见 [MCP 接入](docs/mcp.md)。

## 页面

| 视图 | 内容 |
|---|---|
| **懂我** | 从你的标星/收藏/解析/跳过算出可追溯的口味画像，并按它推荐新项目 |
| **解析** | 单仓库中文档案：项目介绍 → 判断 → 能力 → 同类 → 文件树 → 发布 → README；可导出 PDF 报告 |
| **雷达** | 检索已解析的项目、按判断筛选、对比和导出 Markdown |
| **趋势** | Trending 日/周/月榜 + 语言筛选 + 新进/上升/掉出差分 |
| **话题** | GitHub 精选话题 + 你标星仓库里的高频话题 |
| **探索** | GitHub 编辑精选集合（Collections） |
| **标星** | 你 GitHub 账号标星的仓库，可刷新、可取消 |
| **收藏** | 本机关注列表，只存本地，不影响 GitHub |
| **设置** | 模型 / GitHub Token / token 用量 / 存储与巡检 |

## 设计上唯一重要的一件事

信息分两类，用**不同的契约**切断：

- `profile/1` —— star 数、提交频率、贡献者、许可证。**纯程序算**，不依赖模型。
- `brief/1` —— 解决什么问题、不适合谁、值不值得用。**模型判断**，按需生成。

模型拿到的输出契约里**物理上不存在** `health` 字段，不能覆盖程序计算的指标。模型写出的文字仍需核对证据。

## README

无论中英文一律解析，产出两样东西：

- **项目介绍**（`brief.identity.summary`）—— 讲清是什么、给谁用、怎么上手、门槛在哪
- **章节目录**（`readme/1.sections`）—— 逐节一句中文导语，点击跳到原文对应位置

默认展示主 README 原文，可点「译成中文」按需翻译（代码块不送模型，结果按内容哈希缓存）。

## 校验

```bash
pnpm typecheck   # tsc --noEmit
pnpm test        # 契约、闸门、行号保真、指标、管线降级、巡检、保留策略、前端渲染
node scripts/bench.ts   # 批量验收，输出状态/置信/重试次数对照表
```

契约是唯一真源（`contracts/*.schema.json`），校验器直接跑在它上面，不复制 schema。

## 文档

- [当前设计](docs/design.md) —— 现行约束、数据流与降级行为
- [设计沿革](docs/design-history.md) —— 历史取舍与阶段性验收记录（非待办清单）

## Web 版功能状态

| 能力 | 状态 |
|---|---|
| 语义搜索：跨语言查找公开项目、中文说明与原文摘录 | ✅ |
| 中文解析 + 证据闸门 + 全中文 | ✅ |
| 项目介绍段落 / 能力 / 同类 / 判断口径 | ✅ |
| README 章节目录、图片图集、按需翻译 | ✅ |
| 文件树（层级、可查看）、发布产物下载 | ✅ |
| Trending 抓取、快照、差分、语言筛选 | ✅ |
| 精选话题、精选集合、你的高频话题 | ✅ |
| 通知：站内收件箱 + RSS + Webhook | ✅ |
| 调度器：榜单抓取 / 关注巡检 / 数据保留 | ✅ |
| 标星同步（写操作需显式开启）、本地收藏 | ✅ |
| 设置页：模型、Token、用量、存储 | ✅ |
| 口味画像与个性化推荐（可追溯、可负反馈） | ✅ |
| 多仓库对比（客观指标 vs 判断结论分组） | ✅ |
| MCP 服务：让外部 agent 查询同一份判断 | ✅ |
| 导出 PDF 报告（A4 排版、可点击大纲、图片内嵌） | ✅ |
| OAuth 多设备授权 | ❌ 当前用 PAT |
