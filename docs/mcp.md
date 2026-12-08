# 接入 Agent（MCP）

GA 提供一个 MCP 服务，让 Claude Code、Cursor 这类 agent 直接查询你的技术判断——
用的是同一份本地数据库，不存在网页和 agent 两套真相。

## 配置

Claude Code / Cursor 的 MCP 配置里加一项（路径换成你的实际路径）：

```json
{
  "mcpServers": {
    "github-assistant": {
      "command": "node",
      "args": ["/Users/yunnn/CodeProject/github_assistant/packages/mcp/src/index.ts"]
    }
  }
}
```

不需要启动网页服务，不需要额外依赖。配置读的是**设置页里的值**（数据库设置 > .env），
和网页行为一致。

## 工具

| 工具 | 作用 | 说明 |
|---|---|---|
| `ga_analyze` | 解析一个仓库，返回中文判断 | 按 head_sha 缓存，重复调用不重复计费 |
| `ga_search` | 搜 GitHub 仓库 | 支持搜索语法，如 `topic:mcp stars:>500` |
| `ga_taste` | 查出你的口味画像 | 程序计算，可追溯 |
| `ga_recommend` | 按口味推荐新项目 | 候选由程序给，模型只挑选和解释 |
| `ga_compare` | 对比 2–5 个仓库 | 只用已有结论，不重新解析 |
| `ga_trending` | 趋势榜 | 读本地快照 |

## 为什么不引官方 SDK

协议本身只有十来种消息，agent 实际用到的只有 `initialize` / `tools/list` / `tools/call`。
引一个 SDK 会让「运行时依赖只有 ajv + fastify」这条约束破功，而这条约束是这个项目
零构建、秒启动的基础。协议实现见 `packages/mcp/src/protocol.ts`，约 120 行。

## 边界

和网页同样的诚实原则：

- 没有解析结论时如实说没有，不编
- 判断结论带置信度，客观指标与判断分开返回
- 模型推荐的仓库若不在候选集内会被丢弃（`ga_recommend` 内部闸门）

## 手动验证

```bash
printf '%s\n' \
'{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{}}}' \
'{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
| node packages/mcp/src/index.ts
```
