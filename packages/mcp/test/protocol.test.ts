import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest, PROTOCOL_VERSION, toolResult, type ToolDefinition } from '../src/protocol.ts';

const tools = new Map<string, ToolDefinition>();
tools.set('echo', {
  name: 'echo',
  description: '回显',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  async handler(args) {
    return { echoed: args['text'] ?? null };
  },
});

const boom: ToolDefinition = {
  name: 'boom',
  description: '总是失败',
  inputSchema: { type: 'object', properties: {} },
  async handler() {
    throw new Error('内部错误');
  },
};
tools.set('boom', boom);

test('MCP：握手回显客户端支持的协议版本', async () => {
  const res = await handleRequest(
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
    tools,
  );
  const result = res?.result as { protocolVersion: string; capabilities: { tools: unknown } };
  assert.equal(result.protocolVersion, '2025-03-26');
  assert.ok(result.capabilities.tools, '必须声明 tools 能力，否则客户端不会调用工具');
});

test('MCP：客户端协议版本不认识时回落到自己的', async () => {
  const res = await handleRequest(
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } },
    tools,
  );
  assert.equal((res?.result as { protocolVersion: string }).protocolVersion, PROTOCOL_VERSION);
});

test('MCP：通知不回复（否则客户端会收到多余消息）', async () => {
  const res = await handleRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }, tools);
  assert.equal(res, null);
});

test('MCP：tools/list 暴露名称、描述与输入 schema', async () => {
  const res = await handleRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, tools);
  const list = (res?.result as { tools: { name: string; inputSchema: unknown }[] }).tools;
  assert.deepEqual(list.map((t) => t.name), ['echo', 'boom']);
  assert.ok(list.every((t) => t.inputSchema));
});

test('MCP：调用工具返回可读文本内容', async () => {
  const res = await handleRequest(
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hi' } } },
    tools,
  );
  const content = (res?.result as { content: { type: string; text: string }[] }).content;
  assert.equal(content[0]?.type, 'text');
  assert.deepEqual(JSON.parse(content[0]!.text), { echoed: 'hi' });
});

test('MCP：工具抛错时返回 isError 而不是断掉连接', async () => {
  const res = await handleRequest(
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'boom', arguments: {} } },
    tools,
  );
  const result = res?.result as { isError?: boolean; content: { text: string }[] };
  assert.equal(result.isError, true);
  assert.match(result.content[0]!.text, /内部错误/);
});

test('MCP：未知工具与未知方法给出明确的 JSON-RPC 错误码', async () => {
  const unknownTool = await handleRequest(
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nope', arguments: {} } },
    tools,
  );
  assert.equal(unknownTool?.error?.code, -32602);

  const unknownMethod = await handleRequest({ jsonrpc: '2.0', id: 6, method: 'resources/list' }, tools);
  assert.equal(unknownMethod?.error?.code, -32601);
});

test('MCP：字符串结果直接原样输出，不再套一层 JSON', () => {
  const r = toolResult('纯文本');
  assert.equal(r.content[0]?.text, '纯文本');
});
