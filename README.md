# github_assistant

把 GitHub 项目变成**中文可用性判断**，而不是翻译 README。

## 现在能做什么

```bash
export GITHUB_TOKEN=...        # 可选；不填走匿名配额（60 次/小时）
export DEEPSEEK_API_KEY=...    # 不填则只产出客观档案，不生成解析结论

pnpm ga analyze honojs/hono            # 中文解析
pnpm ga analyze honojs/hono --json     # 完整 RepoView（profile + brief）
pnpm ga analyze honojs/hono --force    # 忽略「自带中文 README 则跳过」
pnpm ga analyze honojs/hono --mock     # 离线联调，不调用真实模型
```

零构建：Node 25 直跑 `.ts`，唯一运行时依赖是 ajv。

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
pnpm test        # 21 个用例：契约、闸门、normalize 行号保真、指标、许可证
```

契约是唯一真源（`contracts/*.schema.json`），校验器直接跑在它上面，不复制 schema。

## 文档

- [设计稿](docs/design.md) —— 决策、数据模型、降级矩阵、验收状态、已知差距

## 状态

Phase 0（中文解析）已落地并联网验证。Web UI、Trending、OAuth 尚未实现。
