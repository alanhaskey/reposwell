/**
 * MCP 的 JSON-RPC 外壳。
 *
 * 不引官方 SDK：协议本身只有十来种消息，而引一个 SDK 会让「运行时依赖只有 ajv + fastify」
 * 这条约束破功。这里只实现 agent 实际会用到的那部分：initialize、tools/list、tools/call。
 *
 * 传输用 stdio，消息按行分隔（一条 JSON 一行）。
 */

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export const PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Promise<unknown>;
}

export function ok(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

export function fail(id: string | number | null, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/** 工具执行结果统一成 MCP 的 content 结构；结构化数据也序列化进 text，方便 agent 直接读。 */
export function toolResult(payload: unknown, isError = false) {
  return {
    content: [
      {
        type: 'text' as const,
        text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

export function handleRequest(
  req: JsonRpcRequest,
  tools: Map<string, ToolDefinition>,
): Promise<JsonRpcResponse | null> {
  const id = req.id ?? null;

  // 通知没有 id，也不需要回复
  if (req.id === undefined || req.id === null) {
    return Promise.resolve(null);
  }

  switch (req.method) {
    case 'initialize': {
      const requested = (req.params as { protocolVersion?: string } | undefined)?.protocolVersion;
      const version = requested && SUPPORTED.has(requested) ? requested : PROTOCOL_VERSION;
      return Promise.resolve(
        ok(id, {
          protocolVersion: version,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'reposwell', version: '0.1.0' },
          instructions:
            'RepoSwell 把 GitHub 项目转成中文可用性判断。分析前先看 ga_taste 了解用户口味；' +
            '结论中的客观指标由程序计算，判断由模型生成且已通过证据闸门。',
        }),
      );
    }

    case 'ping':
      return Promise.resolve(ok(id, {}));

    case 'tools/list':
      return Promise.resolve(
        ok(id, {
          tools: [...tools.values()].map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        }),
      );

    case 'tools/call': {
      const params = req.params as { name?: string; arguments?: Record<string, unknown> } | undefined;
      const name = params?.name;
      const tool = name ? tools.get(name) : undefined;
      if (!tool) return Promise.resolve(fail(id, -32602, `未知工具：${name ?? '(空)'}`));

      return tool
        .handler(params?.arguments ?? {})
        .then((result) => ok(id, toolResult(result)))
        .catch((err: Error) => ok(id, toolResult({ error: err.message }, true)));
    }

    default:
      return Promise.resolve(fail(id, -32601, `不支持的方法：${req.method}`));
  }
}
