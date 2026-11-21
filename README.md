# github_assistant

把 GitHub 项目变成**中文可用性判断**，而不是翻译 README。

## 现在能做什么

```bash
pnpm ga analyze honojs/hono            # 中文解析
pnpm ga analyze honojs/hono --json     # 完整 RepoView（profile + brief）
pnpm ga analyze honojs/hono --force    # 忽略「自带中文 README 则跳过」
pnpm ga analyze honojs/hono --mock     # 离线联调，不调用真实模型
```

网页：`node packages/server/src/index.ts` → http://127.0.0.1:8787

两个视图：**解析**（单仓库中文解析）与 **趋势**（GitHub Trending 日/周/月榜 + 差分 + 中文一句话）。

配置写在项目根 `.env`（见 `.env.example`），CLI 与服务启动时自动加载，shell 里 export 的值优先。

零构建：Node 25 直跑 `.ts`，前端是原生 HTML/CSS/JS。运行时依赖只有 ajv 与 fastify。

## 设计上唯一重要的一件事

信息分两类，用**不同的契约**切断：

- `profile/1` —— star 数、提交频率、贡献者、许可证。**纯程序算**，永远可用。
- `brief/1` —— 解决什么问题、不适合谁、值不值得用。**模型判断**，按需生成。

模型拿到的输出契约里**物理上不存在** `health` 字段，所以它没有任何位置编造数字。这不是 prompt 里请求它别编，是结构上做不到。

## 中文 README

自带中文 README 的仓库默认**不解析**——用户要的是"看得懂"，不是"多一份摘要"。展示原文 + 客观档案，成本为零。需要时用 `--force` 手动生成。

## 校验

```bash
pnpm typecheck   # tsc --noEmit
pnpm test        # 66 个用例：契约、五道闸门、行号保真、指标、license、管线降级
node scripts/bench.ts   # 批量验收，输出状态/置信/重试次数对照表
```

契约是唯一真源（`contracts/*.schema.json`），校验器直接跑在它上面，不复制 schema。

## 文档

- [设计稿](docs/design.md) —— 决策、数据模型、降级矩阵、验收状态、已知差距

## 状态

- **Phase 0 中文解析**：已落地并接入真实模型验证（8 仓库平均置信 0.78，单仓 17–32s，无重试）
- **Phase 1 动态助手**：Trending 日/周/月抓取 + 批次快照 + 新进/上升/下降/掉出差分 + 批量中文一句话
- **可解释性**：置信度翻译为「证据充分/有限/不足」并附依据；判断口径三处统一
- **全中文**：术语映射 + 自动拦截中英混杂
- **调度器**：常驻时自动抓榜（日榜 2 小时、周榜 6 小时），幂等且有失败隔离
- **通知闭环**：新进/涨幅异常筛选 → 站内收件箱 + RSS 订阅 + Webhook
- **详情页**：首屏信息（标题/简介/star-watch-fork/标签）→ 判断 → 文件树（可检索、可查看）→ 协议与可下载发布 → README
- **README 导读**：不再按语言跳过；逐节中文导语 + 文档质量评估 + 图片图集
- **并行**：brief 与 README 导读按证据来源并行，各自缓存
- **模型分工**：判断类用主模型，中文一句话用 `DEEPSEEK_MODEL_FAST`
- **趋势**：语言筛选；话题检索走官方 Search API
- **标星**：同步你账号的 GitHub stars（只读）；写操作需 `GA_ALLOW_WRITE=1` 并留审计
- **收藏**：本地关注列表，只存本机，不影响 GitHub
- **搜索**：输入关键词走 GitHub Search API 给候选，`owner/repo` 直接定位

三个痛点均已覆盖：解析、动态、收藏。OAuth（多设备授权）未实现，当前用 PAT。
