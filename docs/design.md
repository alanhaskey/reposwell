# github_assistant — Phase 0 设计稿（中文解析）

> 状态：**已落地并联网验证**　｜　范围：仅痛点①　｜　契约：`contracts/*.v1.schema.json`

---

## 1. 已锁定的决策

| 维度 | 决策 | 由此产生的硬约束 |
|---|---|---|
| 部署 | 本地 Docker 单机 | 无多租户、无配额系统；单进程 + SQLite 即够 |
| 写权限 | 先只读，写操作后置为可选开关 | Phase 0 **不接入 OAuth**；写路径将来独立成模块 + 审计表 |
| 起点 | 中文解析 | 不碰 Trending 抓取、不碰 star 同步 |
| 技术栈 | TypeScript 单仓 | `core` 定义契约与管线，`server`/`web`/`cli`/`mcp` 都只是消费者 |
| 中文 README | **默认跳过解析**，改为按需「生成精简介绍」按钮 | 没有 brief 是合法状态，因此契约必须拆分为 profile / brief |

**为什么 Phase 0 严格不碰抓取和 OAuth**：这两项是全系统最脆弱、最贵的部分（HTML 解析随 GitHub 改版失效；`public_repo` 是不可逆的授权面放大）。把它们挡在门外，Phase 0 的失败成本就是"白写了几个 prompt"，而不是"平台塌了"。

---

## 2. 核心洞见：把「会编的」和「算得出的」在结构上分开

一个仓库的信息天然分两类：

- **算得出的**：star 数、提交频率、贡献者数、release 节奏、许可证 SPDX、语言。有唯一正确答案。
- **会编的**：解决什么问题、适合谁、和谁比、值不值得用。没有唯一答案，必须由模型判断。

AI 阅读类工具的失败几乎总是同一个：把两类信息塞进同一个 prompt、同一个输出，模型于是被诱导去补全它看不见的数字。这是**最伤信任**的一类错误——用户一核对 star 数不对，整份结论都不再可信。

本设计用**三份契约**在结构上切断这条路：

```
GitHub ──► profile/1        （纯程序：subject / health / quality / license）
              │
              ├─► 中文 README？──是──► 直接展示 profile + 原文，不调模型
              │
              └──否──► brief.llm.v1  （模型唯一可写：identity / capabilities / verdict…）
                              │
                              ▼ 校验 + 闸门 + 钳制
                        brief/1         （provenance + content）
```

- `brief.llm.v1.schema.json` **物理上不包含** `health`/`subject`/`license`。模型没有任何位置可以写数字——不是靠 prompt 请求它别编，是结构上做不到。
- `profile/1` 永远可用：即使模型挂掉、或用户选择跳过，也能立刻呈现一个仓库。
- 校验器直接跑在 `contracts/*.json` 上（ajv），不复制 schema，避免第二份真源漂移。

---

## 3. 契约要点

字段设计里有三个刻意的差异化选择，直接对应"调研"这个真实场景：

**`identity.notFor`** — 同类产品几乎不做。调研时最有价值的一问是"什么情况下我不该用它"，而 README 几乎从不回答。

**`alternatives[].whenBetter`** — 要求写"什么情况下选它而不是选本仓库"。可判定，不可糊弄。

**`verdict.label = insufficient`** — 产品级设计：README 只有两行时，系统必须承认自己不知道。schema 与代码层双重强制：`insufficient` 时 `confidence ≤ 0.4` 且 verdict 只能是 `insufficient`。

这三条合起来是产品人格：**宁可告诉你"信息不足"，也不给你一份看着漂亮、用起来踩坑的介绍。**

### 3.1 闸门（JSON Schema 表达不了的部分）

`packages/core/src/validate/contracts.ts` 里的 `gate()` 做四件 schema 做不到的事：

| 闸门 | 作用 | 测试用例 |
|---|---|---|
| 引用完整性 | citation id 不悬空；无证据的能力项直接移除 | `悬空的 citation id 会被摘掉` |
| 出处真实性 | `citation.ref` 必须逐字来自输入证据表，否则判为**自造出处** | `自造出处的 citation 会被清除` |
| 摘录真实性 | `citation.quote` 必须真实存在于被引证据中（抹空白后比对） | `citation 摘录与出处不符会被判为编造原文` |
| 证据力 | 能力项不得只由 topics / 仓库描述支撑 | `能力项不得只靠 topics 标签支撑` |
| 置信度钳制 | README < 1500B、证据 < 3 条、无 manifest 佐证时逐级压低 | `README 过薄时置信度被钳到 0.5` |
| 空话 lint | oneLiner 长度合法但零信息（"一个强大的…"）单独判废 | `空话句式能被识别` |

**关键认知**：schema 全绿 ≠ 产物可信。真正的验收门是「引用可核」和「薄 README 正确降级」，schema 通过只是入场券。

---

## 4. 数据模型（SQLite / node:sqlite）

```sql
repos      (id, full_name UNIQUE, gh_id, default_branch, html_url, first_seen_at, last_synced_at)
snapshots  (id, repo_id, stars, taken_at)          -- 时间序列，星标增速的唯一来源
readmes    (id, repo_id, path, blob_sha, lang, bytes, fetched_at)  -- UNIQUE(repo_id, blob_sha)
briefs     (id, repo_id, head_sha, readme_blob_sha, prompt_version,
            status, brief_json, confidence, model, tokens_in, tokens_out, latency_ms, created_at)
```

`briefs` 独立成表而非塞进 `repos` 一列：解析结果**是有版本的**。同一仓库在 README 改写前后应能对比，prompt 升级前后应能 A/B——这是"绝对稳定"的可观测性前提。

用 `node:sqlite`（Node 内置）而非 better-sqlite3：无 native 编译，换机器不装工具链也能跑。

---

## 5. 管线与降级矩阵

```
resolve → fetch(profile) → [中文 README? 跳过] → 证据装配 → LLM → 校验/修复 → 闸门 → 落库
```

**fetch 用 REST 而非 GraphQL**：GraphQL 强制要求 token，而 Phase 0 必须能在匿名（60 次/小时）下跑通。等 Phase 1 需要批量拉 Trending 时再引入 GraphQL 合并查询，届时只改 client 一层。

单次解析约 6~7 次请求：必需 2 次（repo + readme），其余（根目录清单 / 参与度 / 发版 / 贡献者 / HEAD sha）全部可失败可缺席。

**降级矩阵**（每格都必须保住"页面有可用信息"）：

| 故障 | 行为 | 用户看到 |
|---|---|---|
| 根目录清单失败 | 跳过 manifest 与中文 README 检测 | 正常，notes 说明 |
| 无 README | 不解析 | profile + 「无 README，无法生成结论」 |
| 参与度统计 202/失败 | 回退「90 天内提交数 ÷ 13」 | commitPerWeek90 有值，但标注可能低估 |
| 贡献者超时 | `contributors = null` | 巴士系数降为 `unknown`，**不硬凑** |
| 星标增速首跑 | `starsPerDay30 = null` | 不显示，而非编一个估算 |
| LLM 失败 | `brief = null` | profile 完整，notes 说明原因 |
| 契约校验失败 | 修复循环最多 3 轮 | 仍失败则丢 brief，保留 profile |
| 中文 README | 跳过解析 | profile + 「已跳过解析，可手动生成」 |

---

## 6. 缓存与成本

```
无 brief                                    → 全量解析
head_sha 变 且 readme_blob_sha 变            → 全量重解
head_sha 变 但 readme_blob_sha 未变          → 复用结论，只刷新客观指标（★）
head_sha 未变                                → 直接命中，成本 0
```

★ 是最大的省钱杠杆：大量提交只改代码不动 README，而结论 90% 由 README 决定。

单仓库成本估算（~12k token 输入 / ~1.2k 输出，DeepSeek）：约 ¥0.01/次。**成本不是瓶颈，避免重复解析才是。**

---

## 7. UI 规格（Web 尚未实现，此处为约束）

```
┌──────────────────────────────────────────────────────────────┐
│  [ owner/repo 或 URL                              ] [解析]   │
├──────────────────────────────────────────────────────────────┤
│  判断区（左）                  │  证据区（右）                 │
│  honojs/hono                   │  能力 ▸ 多运行时同构 ·①       │
│  面向边缘运行时的极简 Web 框架  │  同类 ▸ Express  需要成熟中间件│
│  ● 值得看    置信 0.88         │  健康  12.4 提交/周 · 9天/版  │
│  不适合 ▸ 要开箱即用全栈脚手架  │  ⚠ 中间件生态远小于 Express   │
├──────────────────────────────────────────────────────────────┤
│  README 原文 · JSON · 重新解析          ● 3 分钟前 · abc123f   │
└──────────────────────────────────────────────────────────────┘
```

**零冗余的落地规则**：

| 常规做法（禁止） | 本设计 |
|---|---|
| "欢迎使用，输入仓库地址即可开始" | 直接一个输入框 + placeholder |
| 卡片上 6 枚徽章 | 只留 3 个数字，放"健康"区 |
| "AI 正在分析，请稍候…" | 骨架屏，零文案 |
| "暂无数据，去搜索吧" | 一行 placeholder |
| 置信度写成"AI 置信度：较高（0.88）" | `置信 0.88` |

**唯一允许啰嗦的地方**：`insufficient` 状态必须出现明确文案——"README 信息不足以判断，以下是客观数据"。保持沉默会让用户把"没话说"误读成"结论就是这样"。**安全告知不能靠自明布局**。

**三效合一**：同一个 profile/brief 契约有三个消费者，谁都不裁剪字段——Web（UX）、`ga analyze --json`（DX）、MCP tool（AX）。UI 只是契约的投影，所以改版不会破坏 CLI 和 agent。

---

## 8. 目录结构（实际）

```
github_assistant/
├─ contracts/                     # 唯一真源，先于一切代码
│  ├─ profile.v1.schema.json      # 客观档案（零 LLM）
│  ├─ brief.llm.v1.schema.json    # 模型唯一可写区
│  └─ brief.v1.schema.json        # provenance + content
├─ packages/
│  ├─ core/src/
│  │  ├─ types/domain.ts          # 契约的编译期影子
│  │  ├─ validate/contracts.ts    # ajv 校验 + gate() 四道闸门
│  │  ├─ github/{client,resolve}.ts
│  │  ├─ normalize/readme.ts      # 行号保真的结构化截断
│  │  ├─ health/compute.ts        # 纯函数指标
│  │  ├─ rules/license.ts         # 许可证/巴士系数规则表
│  │  ├─ llm/{provider,deepseek,mock,prompt}.ts
│  │  ├─ db/store.ts              # node:sqlite + 两级缓存
│  │  └─ pipeline/{profile,analyze,run}.ts
│  ├─ core/test/                  # 26 个用例
│  ├─ cli/src/index.ts            # ga analyze
│  ├─ server/src/index.ts         # Fastify：RepoView API + 静态托管
│  └─ web/public/                 # 无构建前端（index.html / app.js / styles.css）
├─ scripts/bench.ts               # 批量验收
└─ docs/design.md
```

`core` 刻意不依赖 Fastify/React：它要能被 CLI 和 MCP 直接调用。若 `core` 里混进 HTTP 层，agent 复用就走不通了。

---

## 9. 验收状态（真实模型已跑）

| # | 门 | 状态 |
|---|---|---|
| 1 | 契约通过 | ✅ 三份契约均由 ajv 直接校验 |
| 2 | 客观零错 | ✅ 实测 honojs/hono：star 33002、387 贡献者、12.7 提交/周 |
| 3 | 引用可核 | ✅ 行号逐行对齐 + quote 必须真实存在于被引证据（两道单测） |
| 4 | 精确缓存 | ✅ 二次运行 `cacheHit=exact`、`tokensIn=0` |
| 5 | README 级缓存 | ✅ head 变 / blob 未变 → 复用结论 |
| 6 | 降级可用 | ✅ 各支路均有 note 与回退 |
| 7 | 中文 README | ✅ 实测 ruanyf/weekly、tj/commander.js 正确跳过 |
| 8 | 性能 | ✅ 17–29s/仓库（真实模型，含网络） |

### 真实模型基线（DeepSeek，8 仓库）

| 指标 | 结果 |
|---|---|
| 成功 | 7 ok / 0 degraded / 0 failed |
| 中文跳过 | 1（commander.js 自带 `Readme_zh-CN.md`） |
| 需重试 | 1（修复前）→ **0**（补 prompt 3b/3c 与重试判据后） |
| 平均置信 | 0.73 → 0.78 |
| 单仓耗时 | 17–32s |

结论质量抽样（人工核对）：

- `tj/co` → **skip**，理由「README 自述为通向 async/await 的过渡方案，能力已被原生语法覆盖」——这是从 README 推断出的真实洞察，不是复述。
- `isaacs/once` → worth，但主动附警告「证据仅覆盖 README 与 package.json，活跃度与生态影响未评估」。
- `sindresorhus/p-tap` → watch，理由点到「定位是小补丁、可替代性强」。

`insufficient` 的真实触发未在 8 个仓库中出现（这些仓库的 README 虽然短，但足以描述定位）。该路径由集成测试兜底：薄 README + 模型强行给 0.95 自信时，产物被钳到 ≤0.5、状态降为 `degraded`。

---

## 10. 已知差距（下一轮优先）

1. **profile 未做 TTL 缓存** — 每次运行仍要 ~7 次 GitHub 请求。配 token 后无感，但重复分析同一仓库时是浪费。
2. **`readmes` 表未存正文** — 换 prompt 重跑需要重新拉 README。
3. **`insufficient` 缺真实样本** — 该路径只有集成测试覆盖，没有真实仓库触发过。
4. **Web 无自动化测试** — 页面是无构建的原生实现，目前只有语法检查。
5. **单机并发未限流** — 只有「同仓库 in-flight 合并」，多个不同仓库并发会同时打满 GitHub/模型配额。

---

## 11. Phase 1 动态助手（已实现）

### 11.1 为什么不是"抓个榜单"

每小时一份 Trending，重复度极高；周榜几乎不变，日榜一半是昨天那批。只做"今天的榜"，用户三天就会关掉。
所以数据骨架是**批次快照 + 差分**：

```
trend_snapshots(batch_id, taken_at, period, language, rank, full_name, ...)
   ↓ 相邻两批对比
新进(new) / 上升(up) / 下降(down) / 掉出(dropped)
```

GitHub **不保留 Trending 历史**（无官方 API，只能抓 HTML），所以这份时间序列只能自己攒——越早开始越值钱。

### 11.2 三级成本分层

| 层级 | 触发 | 成本 | 产出 |
|---|---|---|---|
| 快照级 | 每次抓榜 | ~800 token / 整批（一次批量调用） | 一句话中文定位 |
| 完整解析 | 用户点进详情 | ~12k token / 仓库 | 能力/不适合/同类/判断 |
| 抓取缓存 | 30 分钟内重复访问 | 0 次 GitHub 请求 | 复用整份 profile |

一开始给 16 个趋势项目都跑完整解析，等于每天白烧 20 万 token；分层后只有用户真正关心的那几个才付费。

### 11.3 抓取稳定性

- **纯 fetch + 解析**，不上无头浏览器：页面是服务端渲染的，Playwright 只会更慢更不稳。
- 解析规则**贴着特征而非 class 名**：星数锚定 `href=".../stargazers"`、语言锚定 `itemprop="programmingLanguage"`、涨幅锚定 `N stars today`。GitHub 调 className 不会整块失效。
- **解析出 0 条即判定失败并抛错**，绝不静默写入空榜单——否则下游会以为"今天没有热门项目"。
- 抓取失败不清空已有快照：展示上一次成功的结果并如实说明。

### 11.4 已知限制

- 无调度器：目前靠访问时 TTL 触发（20 分钟），还没有后台定时任务。
- 只抓全语言榜；按语言筛选 UI 未做（后端已支持 `language` 参数）。
- Topics / Explore 页面未抓（Phase 1 只做 Trending）。

---

## 12. 可解释性、中文纯度与调度

这一节来自实际使用后的反馈：数值指标看不懂、文案中英混杂、中文 README 给了结论却不给原文。
它们的共同点是——**系统内部有信息，但没有翻译成用户能行动的形式**。

### 12.1 置信度 → 证据强度

裸的 `置信 0.80` 对使用者没有意义：高多少算高？该拿它做什么决定？

现在界面显示的是**证据充分 / 证据有限 / 证据不足**，并附一条悬浮说明，写清依据：

```
证据充分：可以由它决定是否采用
依据 README 3.6KB、10 条可跳转原文的引用、依赖清单佐证
模型自评把握 0.80（证据越薄，系统会把它压低）
```

三档映射：`≥0.75 充分` / `≥0.5 有限` / `<0.5 不足`。关键不是阈值，而是每档都配了**下一步动作**
（可据此决策 / 建议核对关键点 / 只当线索）。

### 12.2 值得看 / 观望 / 跳过 的口径

口径同时写进三处，保证界面、CLI、agent 看到的是同一套定义：prompt 第 10 条、契约 `verdict.description`、界面悬浮提示。

| 档位 | 判定口径 |
|---|---|
| 值得看 | 能解决具体问题，且维护活跃、上手成本可接受、无停更或致命许可风险 |
| 观望 | 方向有价值但现在不宜投产（项目年轻、维护不稳、生态薄弱），或证据不足 |
| 跳过 | 已停滞、已被更优方案覆盖，或明确不适用于常见场景 |

### 12.3 全中文

用户的要求是「完全中文」，不是「大部分中文」。实现分两层，共用一张表（`rules/chinese.ts`）：

- **生成时**：术语映射表拼进 system prompt（framework→框架、runtime→运行时、toolkit→工具集…）
- **校验时**：`lintChinese()` 扫出残留英文词并打回重写

刻意保留的：专有名词与通用缩写（GitHub、MIT、TypeScript、AI、API、CLI、SDK、LLM、GPU）。
把 API 写成「应用程序编程接口」不是中文化，是翻译腔——这条边界写进了代码注释，便于日后调整。

实际效果（修复前 → 修复后）：

```
修前：基于 Web Standards 的轻量 Web framework，可在任何 JS runtime 运行
修后：基于网页标准的轻量极速网页框架，跨多运行时
```

### 12.4 标题与「关于」分离

- **标题**（oneLiner）：系统生成的定位，回答「是什么 + 给谁用」
- **关于**（about，新增字段）：仓库自述描述的中文版，作为副标题小字

二者信息源不同，混在同一行会让用户分不清哪个是事实、哪个是判断。

### 12.5 协议可读化

协议名缩写本身不含信息量，用户真正要问的是「能不能商用、要不要开源」。所以：

- 彩色徽标按风险分为 无风险 / 留意 / 高风险 三档
- 悬浮给出该协议的一句话说明（内置 MIT、Apache-2.0、BSD、ISC、MPL、LGPL、GPL、AGPL、CC 等 16 项）
- 未知协议不猜，明确写「条款需人工确认」

### 12.6 中文 README 内联渲染

自带中文 README 时跳过解析，但**必须把原文渲染出来**——让用户跳去 GitHub 才能读，
等于把「跳过解析」做成了「什么都不给」。

Markdown 渲染器是自己写的（`web/public/markdown.js`），全部用 `createElement` / `textContent`
构造，**结构上不存在 HTML 注入面**。引 marked + DOMPurify 两个依赖 + 一套清洗规则，
比这 200 行更难审计。

### 12.7 缓存与并发

| 层 | 策略 | 效果 |
|---|---|---|
| 客户端 | 5 分钟内存缓存 + 命中后后台静默刷新 | 二次点击立即出结果，内容变了才替换 |
| 服务端抓取 | TTL 缓存 + **结构版本号** | 命中时零 GitHub 请求 |
| 趋势 | 启动后预加载 | 切换视图不等网络 |
| 模型调用 | tagline 分块并行（12 项/块，3 并发） | 大批量靠并发换延迟 |

**结构版本号**是这一轮踩出来的：新增 `license.summary` 后，旧缓存里没有该字段，
界面一直显示空——表现为「新加的字段永远是空」这种极难排查的故障。
现在 payload 带版本，不符即视为未命中。

### 12.8 调度器

服务常驻时自己攒时间序列，日榜每 2 小时、周榜每 6 小时检查一次，两者并行抓。

幂等口径不是「跑过就别跑」而是「当前批次是否足够新」——这样进程重启、手动刷新、
定时触发三种来源不会互相打架。抓取失败不影响已有快照，`Promise.allSettled` 保证
日榜失败不拖垮周榜。

---

## 13. 通知闭环（推送）

调度器在攒数据，但如果没人看，等于没做。这一节补上「事件 → 收件箱 → 订阅通道」。

### 13.1 只推少数几条

一天十几个新进榜，全推等于没推。通知的价值来自稀缺性，所以核心是**筛选**而不是转发：

```
候选 = 新进榜 或 当日涨幅 ≥ 阈值（默认 200）
分数 = 涨幅 + (新进加权 150) + (名次靠前加权)
同一仓库只保留最高分的一条，取前 4 条
```

口径刻意简单到用户能自己核对——复杂评分模型在个人工具里是负债：出问题时你无法解释，也无法调。

### 13.2 去重按「天」

`dedupe_key = period:repo:kind:YYYY-MM-DD`，配合 `INSERT OR IGNORE` 实现幂等。

为什么是天而不是「永久」：同一个仓库下周再火一次，那确实是新信息，应该再推。
为什么是天而不是「每次抓取」：手动刷新、调度器、进程重启补跑三种触发会重复抓取同一批，
不去重就会连续弹 4 条相同的提醒。

### 13.3 三条投递通道

| 通道 | 定位 | 成本 |
|---|---|---|
| 站内收件箱 | 默认，打开即见 | 零配置 |
| RSS (`/api/v1/feed.xml`) | 零密钥、任何阅读器可订阅、天然带历史 | 零配置 |
| Webhook (`GA_WEBHOOK_URL`) | 接 IM/中转的外部出口 | 一个 URL |

**刻意不内置钉钉/飞书/企业微信/Bark 各一套适配**：那是一堆需要长期维护的格式转换。
一个 JSON 载荷 + 你自建中转更稳，将来要加适配器也只是在上游加一层。

RSS 这一条尤其被低估：自托管工具里它是最省事的"推送"——手机阅读器订阅一次，之后不用管。

### 13.4 失败隔离

- Webhook 投递失败只记录日志，不重试、不影响站内收件箱
- 抓取失败不影响已有快照（Phase 1 已建立）
- 标记已读失败不阻塞界面

---

## 14. 页面结构与 README 导读

### 14.1 信息次序按「你会先问什么」排

```
仓库名                                     ← 我在看哪个
中文简介（about）                           ← 它是什么
Star · Watch · Fork · +Star/天             ← 有多少人在用（全部可点，跳 GitHub）
主题标签                                    ← 属于哪个领域
────────────────────────────────────
判断卡：值得看/观望/跳过 + 证据强度 + 理由 + 不适合
────────────────────────────────────
能力（每条挂可跳转引用） · 同类 · 警告
────────────────────────────────────
文件（可检索、点击查看内容）  │  协议 · 最新发布（点击即下载）
────────────────────────────────────
README：质量评估 → 逐节导读 → 图片 → 原文
```

早期版本把这些都揉在一个头部里，结果是「标题和关于分不清」。现在标题只放仓库名，
「关于」独立成副标题，`about` 字段由模型把仓库自述翻成中文。

### 14.2 README 不再按语言跳过

上一版对自带中文 README 的仓库直接跳过解析。这个判断是错的：**中文写得差同样需要导读**，
而且跳过之后用户只剩下原文，等于什么都没帮上。

现在一律解析，并且 README 自己也要被评价（`readme/1` 契约）：

- `quality.level`：thin / ok / rich
- `quality.issues`：这份文档自己缺什么
- `sections[]`：逐节中文导语 + 是否「必看」

实测价值很直接——lazygit 的 README 被指出「未列出 git 版本等前置要求」「缺少首次启动的配置与入门引导」；
hono 被指出「Quick Start 只有一行命令」「正文多外链，仓库内信息少」。这不是翻译能给出的信息。

### 14.3 并行按证据来源拆，不按流水线阶段拆

「README 解析 → 拿结果去总结」是**错的拆法**：总结模型看不到原文，只能复述二手结论，
上下文也没省下来。真正互不依赖的两个任务是：

| 任务 | 输入 | 输出 |
|---|---|---|
| 判断与能力（brief） | README + 依赖清单 + 客观指标 | 值不值得用、能力、同类 |
| README 导读（readme/1） | README 章节 | 逐节导语 + 文档质量评估 |

两者输入不相交、缓存各自失效（`briefs` / `readme_digests` 两张表），可以真并行。
实测两个任务并发后总耗时 3.6s，与单跑 brief 基本持平。

### 14.4 README 的 HTML 归一化

大量热门 README 靠 HTML 排版：`<img>` 控尺寸、`<div align="center">` 居中、`<details>` 折叠。
只认 markdown 语法会有两个后果——图一张都抓不到（lazygit 全部截图都是 HTML），
或者页面上直接显示 `<div align="center">` 这种字面标签。

所以入库前做一次归一（`prepareReadmeMarkdown`）：

1. 去注释块（赞助商头像都藏在这里）
2. `<img>` → `![]()`（先于剥离标签，否则图会连标签一起被抹掉）
3. `<a href>x</a>` → `[x](href)`
4. 去掉剩余标签只留文字
5. 图片地址解析为绝对地址

**全程跳过围栏代码块**：代码里的 `<div>` 是内容，不是标签。

### 14.5 图片地址的三个坑

| 坑 | 现象 | 处理 |
|---|---|---|
| 相对路径 | 浏览器请求本站得到 404 | 解析到固定 commit 的 raw 地址（用 sha 不用分支名，避免内容漂移） |
| `../` 越界 | `../assets/x.png` 从仓库根解析会吃掉 sha | 逐段解析并夹在仓库根（GitHub 渲染也是这样裁的） |
| 噪音图 | 徽章、赞助商头像挤满图集 | shields/badge 域名、`alt` 含 avatar、`github.com/x.png` 一律排除 |

`data:` 内联图片直接不渲染：体积不可控，而且可能是追踪像素。

---

## 15. 交互补全、模型分工与收藏管理

### 15.1 章节跳转与图片放大

- 导读里的章节点击 → **滚动到原文对应标题**并高亮 1.2 秒（此前是跳 GitHub，多一次跳转就多一次丢失上下文）
  - 实现方式：markdown 渲染时给每个标题写 `data-heading`，按标题文本定位
  - 找不到标题时展开原文并滚到 README 区，不做静默失败
- 图集与正文里的图片点击 → 全屏放大（Esc 或点背景关闭）

### 15.2 模型分工

| 任务 | 模型 | 理由 |
|---|---|---|
| 值不值得用、能力、同类、README 导读 | `DEEPSEEK_MODEL`（主） | 判断类，质量不能拿便宜模型换 |
| 趋势/话题/收藏的中文一句话 | `DEEPSEEK_MODEL_FAST`（可选） | 只做压缩，是整条链里最便宜的一环 |

快模型未配置时自动回落到主模型，不引入「必须配两个 key」的负担。

### 15.3 语言筛选与话题

**语言筛选**：GitHub Trending 本身就支持 `/trending/<lang>?since=daily`，直接透传即可，
快照按 `(period, language)` 分别存储、分别算差分。

**话题**：走**官方 Search API**（`q=topic:x`）而不是抓 `github.com/topics/<x>` 的 HTML。

这是刻意的不对称：Trending 抓 HTML 是因为**官方没有接口**；Topics 有接口，就不该抓。
抓 HTML 的代价是布局一变就整块失效，而 Search API 还顺带给了 stars 排序与结构化字段。

### 15.4 收藏管理的权限口径

**默认只读**。同步只调 `GET /user/starred`，不需要任何写权限。

写操作（标星/取消）需要 token 具备 `public_repo` 或 `repo`——GitHub 文档原文是
「Also required for starring public repositories」，也就是说**你所有公开仓库的读写权**。
这个授权面远大于「管理收藏」本身，所以：

- 必须显式设置 `GA_ALLOW_WRITE=1` 才放行，否则返回明确错误（不是静默失败）
- 每次写都落 `star_actions` 审计表，可回溯
- 界面上直接标出当前是「只读」还是「写操作已开启」

**中文一句话只按需生成**：打开收藏列表时 `ensureTaglines` 传入 `provider: null`，
只读缓存、绝不触发模型调用；要批量补标签必须点「生成中文标签」（默认 40 个）。
「打开列表 → 悄悄烧掉上百次调用」是很坏的默认行为。

---

## 16. Phase 0 明确不做

OAuth 与 stars 同步（Phase 2/3）· 推送与调度器 · MCP server（Phase 3，core 已预留）· 多用户/权限/配额
