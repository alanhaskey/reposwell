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
│  ├─ core/test/                  # 21 个用例
│  └─ cli/src/index.ts            # ga analyze
└─ docs/design.md
```

`core` 刻意不依赖 Fastify/React：它要能被 CLI 和 MCP 直接调用。若 `core` 里混进 HTTP 层，agent 复用就走不通了。

---

## 9. 验收状态

| # | 门 | 状态 |
|---|---|---|
| 1 | 契约通过 | ✅ profile / brief / content 三份均通过 ajv |
| 2 | 客观零错 | ✅ 实测 honojs/hono：star 33002、387 贡献者、12.7 提交/周 |
| 3 | 引用可核 | ✅ 行号逐行对齐有单测兜底 |
| 4 | 精确缓存 | ✅ 二次运行 `cacheHit=exact`、`tokensIn=0` |
| 5 | README 级缓存 | ✅ 已实现（head 变 / blob 未变 → 复用） |
| 6 | 降级可用 | ✅ 各支路均有 note 与回退 |
| 7 | 中文 README | ✅ 实测 ruanyf/weekly 正确跳过 |
| 8 | 性能 | ⏳ 未压测（需真实 LLM） |

**尚未验证的关键一项**：真实模型下的幻觉率（验收门 #3 的实质指标）需要 DEEPSEEK_API_KEY 才能跑。当前 mock 只证明管线与闸门可用，不证明结论质量。

---

## 10. 已知差距（下一轮优先）

1. **真实模型未跑过** — 没有 key，`brief` 的质量与修复率均未知。这是当前最大未知。
2. **profile 未做 TTL 缓存** — 每次运行都重拉 ~7 次请求。配 token 后无感，匿名下每次都要吃配额。计划加 30 分钟 TTL。
3. **readmes 表未存正文** — 复用结论时不需正文，但想 offline 重算或换 prompt 重跑就要重拉。
4. **Web 与 server 未实现** — Phase 0 只交付 CLI，UI 待做。
5. **`oneLiner` 上限 60 字** 尚未在真实模型上验证是否会挤压表达。

---

## 11. Phase 0 明确不做

Trending/Topics 抓取（Phase 1）· OAuth 与 stars 同步（Phase 2/3）· 推送与调度器（Phase 1 起）· MCP server（Phase 3，core 已预留）· 多用户/权限/配额
