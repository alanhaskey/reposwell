#!/usr/bin/env node
/**
 * GA 的 MCP 服务：让 Claude Code / Cursor 之类的 agent 直接查这个人的技术判断。
 *
 * 全部工具直接读本地 SQLite + 调用 core，不经过 HTTP——
 * agent 和网页看的是同一份数据，不存在两套真相。
 *
 * 设计上沿用同一套原则：
 *   - 客观指标由程序算，判断结论已过闸门
 *   - 没有数据就如实说没有；不为了让 agent 满意而编
 */
import { createInterface } from 'node:readline';
import {
  run,
  Store,
  DEFAULT_DB_PATH,
  DeepSeekProvider,
  searchRepos,
  recommend,
  buildTaste,
  buildComparison,
  buildTrendingView,
} from '@ga/core';
import type { LlmProvider } from '@ga/core';
import {
  handleRequest,
  type JsonRpcRequest,
  type ToolDefinition,
} from './protocol.ts';

/**
 * 配置优先级与网页一致：数据库设置 > .env。
 * agent 用的是用户在设置页改过的配置，不是启动时的快照。
 */
function readConfig(): { apiKey: string; baseUrl: string; model: string; githubToken: string } {
  const store = new Store(DEFAULT_DB_PATH);
  try {
    const db = store.allSettings();
    const pick = (key: string, env: string, fallback = '') => db[key] ?? process.env[env] ?? fallback;
    return {
      apiKey: pick('deepseek_api_key', 'DEEPSEEK_API_KEY'),
      baseUrl: pick('deepseek_base_url', 'DEEPSEEK_BASE_URL', 'https://api.deepseek.com'),
      model: pick('deepseek_model', 'DEEPSEEK_MODEL', 'deepseek-chat'),
      githubToken: pick('github_token', 'GITHUB_TOKEN'),
    };
  } finally {
    store.close();
  }
}

function makeLlm(task: string): LlmProvider | null {
  const cfg = readConfig();
  if (!cfg.apiKey) return null;
  return new DeepSeekProvider({
    apiKey: cfg.apiKey,
    ...(cfg.baseUrl ? { baseUrl: cfg.baseUrl } : {}),
    ...(cfg.model ? { model: cfg.model } : {}),
  });
}

function withStore<T>(fn: (store: Store) => Promise<T>): Promise<T> {
  const store = new Store(DEFAULT_DB_PATH);
  return fn(store).finally(() => store.close());
}

const tools: Map<string, ToolDefinition> = new Map();

function tool(def: ToolDefinition) {
  tools.set(def.name, def);
}

tool({
  name: 'ga_analyze',
  description:
    '解析一个 GitHub 仓库，返回中文可用性判断：项目介绍、能力、同类替代、值不值得用及理由。' +
    '客观指标由程序计算；判断由模型生成并已通过证据闸门（引用必须来自真实证据）。' +
    '结果按 head_sha 缓存，重复调用不会重复计费。',
  inputSchema: {
    type: 'object',
    properties: {
      repo: { type: 'string', description: 'owner/repo 或完整 GitHub 地址' },
      force: { type: 'boolean', description: '忽略缓存重新解析，默认 false' },
    },
    required: ['repo'],
  },
  async handler(args) {
    const repo = String(args['repo'] ?? '').trim();
    if (!repo) throw new Error('缺少 repo 参数');
    const cfg = readConfig();

    const view = await withStore((store) =>
      run(repo, {
        token: cfg.githubToken,
        llm: makeLlm('analysis'),
        force: Boolean(args['force']),
      }),
    );

    if (!view.brief) {
      return {
        repo: view.profile.subject.fullName,
        skipReason: view.skipReason ?? '未生成解析',
        facts: view.profile.facts,
        health: view.profile.health,
        license: view.profile.license,
        note: '没有判断结论，只有客观指标。可能是未配置模型，或解析失败。',
      };
    }

    const c = view.brief.content;
    return {
      repo: view.profile.subject.fullName,
      summary: c.identity.summary ?? null,
      oneLiner: c.identity.oneLiner,
      kind: c.identity.kind,
      verdict: {
        label: c.verdict.label,
        reason: c.verdict.reason,
        bestFor: c.verdict.bestFor ?? null,
      },
      capabilities: c.capabilities,
      notFor: c.identity.notFor,
      alternatives: c.alternatives,
      adoption: c.adoption,
      confidence: c.confidence,
      facts: {
        stars: view.profile.health.stars,
        commitPerWeek90: view.profile.health.commitPerWeek90,
        contributors: view.profile.health.contributors,
        createdAt: view.profile.health.createdAt,
        pushedAt: view.profile.health.pushedAt,
        license: view.profile.license?.spdx ?? null,
        archived: view.profile.subject.archived,
      },
      cached: view.brief.provenance.cacheHit ?? false,
    };
  },
});

tool({
  name: 'ga_search',
  description: '在 GitHub 上搜索仓库，返回仓库名、描述、语言、star 数、话题。用于在解析前先找候选。',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '搜索词，支持 GitHub 搜索语法，如 "topic:mcp stars:>500"' },
      limit: { type: 'number', description: '返回条数，默认 8，最多 20' },
    },
    required: ['query'],
  },
  async handler(args) {
    const query = String(args['query'] ?? '').trim();
    if (!query) throw new Error('缺少 query 参数');
    const cfg = readConfig();
    const items = await searchRepos(query, {
      ...(cfg.githubToken ? { token: cfg.githubToken } : {}),
      limit: Number(args['limit'] ?? 8),
    });
    if (items.length === 0) return { query, items: [], note: '没有结果' };
    return { query, items };
  },
});

tool({
  name: 'ga_taste',
  description:
    '返回这个人当前的技术口味画像（话题、语言、项目形态、回避方向）及样本量。' +
    '全部由程序从他的标星/收藏/解析结论/跳过记录算出，可追溯，不是模型猜的。' +
    '在推荐或选型建议之前先调用它。',
  inputSchema: { type: 'object', properties: {} },
  async handler() {
    return withStore(async (store) => buildTaste(store));
  },
});

tool({
  name: 'ga_recommend',
  description:
    '按口味画像推荐新项目。候选由程序从 GitHub 搜出并按匹配度打分，模型只负责挑选和解释。' +
    '模型给出的仓库如果不在候选集内会被丢弃——不会推荐不存在的项目。',
  inputSchema: { type: 'object', properties: {} },
  async handler() {
    const cfg = readConfig();
    return withStore(async (store) =>
      recommend(store, {
        token: cfg.githubToken,
        llm: makeLlm('recommend'),
      }),
    );
  },
});

tool({
  name: 'ga_compare',
  description:
    '对比 2–5 个已解析的仓库：客观指标（star、提交频率、贡献者、发版间隔、许可证）' +
    '与判断结论（值不值得用、上手成本、文档质量、破坏性变更风险）分组呈现。' +
    '只用已有结论，不会为了对比重新解析。',
  inputSchema: {
    type: 'object',
    properties: {
      repos: {
        type: 'array',
        items: { type: 'string' },
        description: '2–5 个 owner/repo',
        minItems: 2,
        maxItems: 5,
      },
    },
    required: ['repos'],
  },
  async handler(args) {
    const repos = Array.isArray(args['repos']) ? (args['repos'] as unknown[]).map(String) : [];
    if (repos.length < 2) throw new Error('至少需要 2 个仓库');
    if (repos.length > 5) throw new Error('最多对比 5 个仓库');
    const cfg = readConfig();

    return withStore(async (store) => {
      const analyses = store.latestAnalysesBy(repos);
      const views = await Promise.all(
        repos.map(async (r) => {
          try {
            return await run(r, { token: cfg.githubToken, llm: null });
          } catch {
            return null;
          }
        }),
      );
      const usable = views.filter((v) => v !== null);
      if (usable.length < 2) throw new Error('可用仓库不足 2 个，无法对比');

      const cmp = buildComparison(
        usable.map((v) => {
          const hit = analyses.get(v.profile.subject.fullName);
          return {
            profile: v.profile,
            brief: (hit?.content ?? null) as never,
            analyzedAt: hit?.analyzedAt || null,
            degraded: hit?.degraded ?? false,
          };
        }),
      );

      // 转成 agent 更好读的矩阵形式
      return {
        columns: cmp.columns.map((c) => c.fullName),
        rows: cmp.rows.map((r) => ({
          dimension: r.label,
          group: r.group === 'facts' ? '客观指标' : '判断结论',
          values: Object.fromEntries(cmp.columns.map((c, i) => [c.fullName, r.values[i] ?? null])),
        })),
        warnings: cmp.warnings,
      };
    });
  },
});

tool({
  name: 'ga_trending',
  description: 'GitHub 趋势榜（日/周/月），返回名次、仓库、涨幅与中文一句话。数据来自本地快照，可指定语言。',
  inputSchema: {
    type: 'object',
    properties: {
      period: { type: 'string', enum: ['daily', 'weekly', 'monthly'], description: '默认 daily' },
      language: { type: 'string', description: '语言过滤，如 typescript；留空为全部' },
    },
  },
  async handler(args) {
    const period = (['daily', 'weekly', 'monthly'] as const).includes(args['period'] as never)
      ? (args['period'] as 'daily' | 'weekly' | 'monthly')
      : 'daily';
    const cfg = readConfig();
    return withStore(async (store) =>
      buildTrendingView(store, {
        period,
        language: String(args['language'] ?? ''),
        refresh: false,
        token: cfg.githubToken,
        taglineProvider: null,
      }),
    );
  },
});

/** 逐行读取 stdin，一条消息一行，响应也按行写出。 */
async function main(): Promise<void> {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

  for await (const line of rl) {
    const text = line.trim();
    if (!text) continue;

    let req: JsonRpcRequest;
    try {
      req = JSON.parse(text) as JsonRpcRequest;
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON 解析失败' } }) + '\n');
      continue;
    }

    const res = await handleRequest(req, tools);
    if (res) process.stdout.write(JSON.stringify(res) + '\n');
  }
}

// 未捕获异常不能打断 stdio 循环，否则 agent 那边会看到连接直接断开
process.on('uncaughtException', (err) => {
  process.stderr.write(`[ga-mcp] ${err.message}\n`);
});
process.on('unhandledRejection', (err) => {
  process.stderr.write(`[ga-mcp] ${String(err)}\n`);
});

void main();
