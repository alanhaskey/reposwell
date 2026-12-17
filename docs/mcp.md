# 接入 Agent（MCP）

RepoSwell 的 Web 版提供 MCP 服务，让 Claude Code、Cursor 这类 agent 直接查询你的技术判断——
用的是同一份本地数据库，不存在网页和 agent 两套真相。

## 配置

Claude Code / Cursor 的 MCP 配置里加一项（路径换成你的实际路径）：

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

不需要启动网页服务，不需要额外依赖。配置读的是**设置页里的值**（数据库设置 > .env），
和网页行为一致。请把 `GA_DB_PATH` 设为网页实际使用的数据库绝对路径，避免工作目录不同时读到另一个库。

## 工具

| 工具 | 作用 | 说明 |
|---|---|---|
| `ga_analyze` | 解析一个仓库，返回中文判断 | 默认复用缓存；`force: true` 重新抓取并生成判断和导读 |
| `ga_search` | 搜 GitHub 仓库 | 默认支持 `topic:mcp stars:>500` 等搜索语法；`semantic: true` 按用途跨语言检索 |
| `ga_taste` | 查出你的口味画像 | 程序计算，可追溯 |
| `ga_recommend` | 按口味推荐新项目 | 候选由程序给，模型只挑选和解释 |
| `ga_compare` | 对比 2–5 个仓库 | 只用已有结论，不重新解析 |
| `ga_trending` | 趋势榜 | 读本地快照 |

### 语义搜索示例

```json
{"name":"ga_search","arguments":{"query":"剪视频加字幕，最好能离线用","semantic":true,"limit":5}}
```

仅 `semantic: true` 会把描述发给模型。返回 `queries`、`items`、`notes` 和 `source`。`semantic` 表示按需求筛过，`items[].reason` 为模型解释，`quote` 可在原始简介或话题中找到；`expanded` / `keyword` 分别表示扩展词或原词结果，不能当作已确认满足需求。

## 为什么不引官方 SDK

协议本身只有十来种消息，agent 实际用到的只有 `initialize` / `tools/list` / `tools/call`。
只实现当前工具需要的协议子集，避免增加运行时依赖。协议实现见 `packages/mcp/src/protocol.ts`，约 120 行。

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
