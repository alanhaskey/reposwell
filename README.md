# github_assistant

把 GitHub 项目变成**中文可用性判断**，而不是翻译 README。

## 启动

```bash
cd github_assistant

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

## 命令行

```bash
pnpm ga analyze honojs/hono            # 中文解析
pnpm ga analyze honojs/hono --json     # 完整 RepoView（profile + brief + readme 导读）
pnpm ga analyze honojs/hono --force    # 忽略缓存强制重解析
pnpm ga analyze honojs/hono --mock     # 离线联调，不调用真实模型
```

## 接入 Agent

GA 同时是一个 MCP 服务，Claude Code / Cursor 可以直接查你的技术判断：

```json
{
  "mcpServers": {
    "github-assistant": {
      "command": "node",
      "args": ["/path/to/github_assistant/packages/mcp/src/index.ts"]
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
| **趋势** | Trending 日/周/月榜 + 语言筛选 + 新进/上升/掉出差分 |
| **话题** | GitHub 精选话题 + 你标星仓库里的高频话题 |
| **探索** | GitHub 编辑精选集合（Collections） |
| **标星** | 你 GitHub 账号标星的仓库，可刷新、可取消 |
| **收藏** | 本机关注列表，只存本地，不影响 GitHub |
| **设置** | 模型 / GitHub Token / token 用量 / 存储与巡检 |

## 设计上唯一重要的一件事

信息分两类，用**不同的契约**切断：

- `profile/1` —— star 数、提交频率、贡献者、许可证。**纯程序算**，永远可用。
- `brief/1` —— 解决什么问题、不适合谁、值不值得用。**模型判断**，按需生成。

模型拿到的输出契约里**物理上不存在** `health` 字段，所以它没有任何位置编造数字。这不是 prompt 里请求它别编，是结构上做不到。

## README

无论中英文一律解析，产出两样东西：

- **项目介绍**（`brief.identity.summary`）—— 讲清是什么、给谁用、怎么上手、门槛在哪
- **章节目录**（`readme/1.sections`）—— 逐节一句中文导语，点击跳到原文对应位置

原文默认英文，可点「译成中文」按需翻译（代码块不送模型，结果按内容哈希缓存）。

## 校验

```bash
pnpm typecheck   # tsc --noEmit
pnpm test        # 103 个用例：契约、闸门、行号保真、指标、管线降级、巡检、保留策略、前端渲染
node scripts/bench.ts   # 批量验收，输出状态/置信/重试次数对照表
```

契约是唯一真源（`contracts/*.schema.json`），校验器直接跑在它上面，不复制 schema。

## 文档

- [设计稿](docs/design.md) —— 决策、数据模型、降级矩阵、验收状态、已知差距

## 状态

| 能力 | 状态 |
|---|---|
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
