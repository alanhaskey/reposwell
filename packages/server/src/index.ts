/**
 * HTTP 层。这里只做三件事：参数解析、调用 core、把错误变成结构化外壳。
 * 任何业务判断都不许出现在此——否则 CLI 与 agent 就拿不到同样的行为。
 */
import Fastify from 'fastify';
import { registerInsights } from './insights.ts';
import { startScheduler } from './scheduler.ts';
import { readConfig, makeProvider, maskSecret } from './config.ts';
import { semanticSearch, MAX_SEARCH_LENGTH } from '@ga/core';
import { buildRss } from './rss.ts';
import { buildReportHtml, type PdfMode } from './pdf/template.ts';
import { htmlToPdf, findChrome } from './pdf/chrome.ts';
import { prefetchImages } from './pdf/images.ts';
import { postWebhook } from './webhook.ts';
import fastifyStatic from '@fastify/static';
import { join, dirname, resolve } from 'node:path';
import { run, buildTrendingView, buildTopicView, resolveTarget, GhClient, Store, DEFAULT_DB_PATH, syncStars, setStar, ensureTaglines, searchRepos, translateMarkdown, TRANSLATE_PROMPT_VERSION, refreshWatch, runMaintenance, getCuratedTopics, getCollections, getCollection, backupDatabase, listBackups, recommend, buildTaste, buildComparison, comparePrompt } from '@ga/core';
import type { LlmProvider, RepoView, RunStage, TrendPeriod, AnalysisRow } from '@ga/core';

interface HttpError extends Error {
  statusCode?: number;
  code?: string;
}

interface RefreshQuery { force?: string; refresh?: string }

function shouldRefresh({ force, refresh }: RefreshQuery): boolean {
  return [force, refresh].some((v) => v === '1' || v === 'true');
}

export interface ServerOptions {
  llm?: LlmProvider | null;
  token?: string | undefined;
  logger?: boolean;
}

/**
 * 同一仓库的并发解析合并成一次。
 * 单用户场景下「双击按钮」是最常见的重复计费来源，用一个 in-flight 表就能挡掉。
 */
const inFlight = new Map<string, Promise<RepoView>>();

/** 报告模板版本。改了 template.ts 的排版就递增，避免旧 PDF 一直从缓存返回。 */
const PDF_TEMPLATE_VERSION = 'report-v1';
/** PDF 缓存很短命：同一份解析结论的导出结果，内存里留着够用就行，不落盘。 */
const pdfCache = new Map<string, { at: number; pdf: Buffer; hasOutline: boolean; warnings: string[] }>();
const PDF_CACHE_TTL = 30 * 60 * 1000;
const PDF_CACHE_MAX = 20;

const PDF_FOOTER = `<div style="width:100%;font-family:Helvetica,Arial,sans-serif;font-size:7pt;color:#999;padding:0 22mm;display:flex;justify-content:space-between;">
  <span></span><span class="pageNumber"></span><span style="width:24mm;text-align:right"></span>
</div>`;
const PDF_HEADER = `<div style="width:100%;font-family:Helvetica,Arial,sans-serif;font-size:7pt;color:#aaa;padding:0 22mm;display:flex;justify-content:space-between;">
  <span></span><span></span>
</div>`;

/** 备份目录跟着数据库走：数据放哪，备份就在它旁边的 backups/。 */
const BACKUP_DIR = join(dirname(resolve(DEFAULT_DB_PATH)), 'backups');
const BACKUP_KEEP = 7;

/** 通知口径：涨幅类默认关（实测占通知总量的三分之二，且很少被认真看）。 */
function highlightOptions(): { includeSurge: boolean } {
  const store = new Store(DEFAULT_DB_PATH);
  try {
    return { includeSurge: store.getSetting('notify_surge') === '1' };
  } finally {
    store.close();
  }
}

/** 文件树很短命，放内存即可；不落库是为了避免大仓库的 tree 撑爆 SQLite。 */
const treeCache = new Map<string, { at: number; value: unknown }>();
const TREE_TTL_MS = 10 * 60 * 1000;

/**
 * 把 core 抛出的领域错误映射成可判定的 HTTP 语义。
 * 不给 agent 留「500 到底是什么」这种模糊地带——它没法据此决定是重试还是换输入。
 */
function classify(err: HttpError): { status: number; code: string } {
  if (typeof err.statusCode === 'number') {
    return { status: err.statusCode, code: err.code ?? 'error' };
  }
  const m = err.message;
  if (m.includes('仓库不存在')) return { status: 404, code: 'repo_not_found' };
  if (m.includes('配额已耗尽')) return { status: 429, code: 'github_rate_limited' };
  if (m.includes('无法识别目标') || m.includes('目标为空')) return { status: 400, code: 'invalid_target' };
  if (m.includes('模型服务')) return { status: 502, code: 'llm_unavailable' };
  return { status: 500, code: 'internal_error' };
}

function toPeriod(raw: string | undefined): TrendPeriod {
  return raw === 'weekly' || raw === 'monthly' ? raw : 'daily';
}

/** 把雷达导出成 Markdown：结论要能带走，否则它就锁在这个 SQLite 里。 */
export function buildRadarMarkdown(items: AnalysisRow[]): string {
  const labelText: Record<string, string> = { worth: '值得用', watch: '观望', skip: '不建议' };
  const lines: string[] = [
    '# 我的技术雷达',
    '',
    `导出时间：${new Date().toISOString().slice(0, 10)}　共 ${items.length} 个项目`,
    '',
  ];

  const groups = new Map<string, AnalysisRow[]>();
  for (const it of items) {
    const list = groups.get(it.label) ?? [];
    list.push(it);
    groups.set(it.label, list);
  }

  for (const label of ['worth', 'watch', 'skip']) {
    const list = groups.get(label);
    if (!list?.length) continue;
    lines.push(`## ${labelText[label] ?? label}（${list.length}）`, '');
    for (const it of list) {
      lines.push(`### ${it.fullName}`, '');
      lines.push(`- 一句话：${it.oneLiner}`);
      if (it.reason) lines.push(`- 理由：${it.reason}`);
      if (it.summary) lines.push(`- 介绍：${it.summary}`);
      lines.push(`- 解析于：${it.analyzedAt.slice(0, 10)}`);
      lines.push('');
    }
  }

  return lines.join('\n');
}

export function buildServer(opts: ServerOptions = {}) {
  const app = Fastify({
    logger: opts.logger ?? false,
    // 只信任本机代理，避免 X-Forwarded-For 被随意伪造
    trustProxy: '127.0.0.1',
  });

  // 每次请求都重新读配置：设置页改完即时生效，不需要重启进程。
  // opts.llm / opts.token 是测试注入，优先级最高。
  const getToken = () => opts.token ?? readConfig().githubToken;
  const getLlm = (task: string): LlmProvider | null => {
    if (opts.llm !== undefined) return opts.llm;
    return makeProvider(readConfig(), task);
  };

  app.setErrorHandler((err: HttpError, _req, reply) => {
    const { status, code } = classify(err);
    reply.status(status).send({ error: { code, message: err.message } });
  });

  app.register(fastifyStatic, {
    root: join(import.meta.dirname, '..', '..', 'web', 'public'),
    index: ['index.html'],
  });

  // ── 设置与用量 ────────────────────────────────────────────
  app.get('/api/v1/settings', async () => {
    const cfg = readConfig();
    return {
      llm: {
        model: cfg.model,
        modelFast: cfg.modelFast,
        baseUrl: cfg.baseUrl,
        keyConfigured: Boolean(cfg.apiKey),
        keyMasked: maskSecret(cfg.apiKey),
        origins: { apiKey: cfg.origins.apiKey, model: cfg.origins.model, baseUrl: cfg.origins.baseUrl },
      },
      github: {
        tokenConfigured: Boolean(cfg.githubToken),
        tokenMasked: maskSecret(cfg.githubToken),
        origin: cfg.origins.githubToken,
      },
      allowWrite: cfg.allowWrite,
      notifySurge: (() => {
        const store = new Store(DEFAULT_DB_PATH);
        try {
          return store.getSetting('notify_surge') === '1';
        } finally {
          store.close();
        }
      })(),
    };
  });

  app.put<{ Body: Record<string, unknown> }>('/api/v1/settings', async (req) => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const setText = (key: string, field: string) => {
        if (!(field in body)) return;
        const v = body[field];
        if (typeof v !== 'string') return;
        store.setSetting(key, v.trim());
      };

      setText('deepseek_api_key', 'deepseekApiKey');
      setText('deepseek_model', 'deepseekModel');
      setText('deepseek_model_fast', 'deepseekModelFast');
      setText('deepseek_base_url', 'deepseekBaseUrl');
      setText('github_token', 'githubToken');

      if (typeof body['allowWrite'] === 'boolean') {
        store.setSetting('allow_write', body['allowWrite'] ? '1' : '');
      }
      if (typeof body['notifySurge'] === 'boolean') {
        store.setSetting('notify_surge', body['notifySurge'] ? '1' : '');
      }

      return { ok: true };
    } finally {
      store.close();
    }
  });

  app.get<{ Querystring: { days?: string } }>('/api/v1/usage', async (req) => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      const days = Math.min(Math.max(Number(req.query.days ?? 30) || 30, 1), 365);
      return store.usageSummary(days);
    } finally {
      store.close();
    }
  });

  app.get('/api/v1/health', async () => {
    const cfg = readConfig();
    return {
      ok: true,
      llm: cfg.model,
      llmConfigured: Boolean(cfg.apiKey),
      githubAuthenticated: Boolean(getToken()),
      starWriteEnabled: cfg.allowWrite,
      metricsEnabled: cfg.metricsEnabled,
    };
  });

  app.get<{ Querystring: { period?: string; language?: string; refresh?: string } }>(
    '/api/v1/trending',
    async (req) => {
      const store = new Store(DEFAULT_DB_PATH);
      try {
        return await buildTrendingView(store, {
          period: toPeriod(req.query.period),
          language: req.query.language ?? '',
          refresh: req.query.refresh === '1',
          token: getToken(),
          taglineProvider: getLlm('tagline'),
          highlight: highlightOptions(),
        });
      } finally {
        store.close();
      }
    },
  );

  // GitHub 精选话题 + 你自己的高频话题（本地统计，零成本）
  app.get('/api/v1/topics/curated', async (_req, reply) => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      return await getCuratedTopics(store);
    } catch (err) {
      reply.status(502).send({ error: { code: 'curated_failed', message: (err as Error).message } });
      return null;
    } finally {
      store.close();
    }
  });

  app.get('/api/v1/collections', async (_req, reply) => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      return await getCollections(store);
    } catch (err) {
      reply.status(502).send({ error: { code: 'collections_failed', message: (err as Error).message } });
      return null;
    } finally {
      store.close();
    }
  });

  app.get<{ Params: { slug: string } }>('/api/v1/collections/:slug', async (req, reply) => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      return await getCollection(store, req.params.slug, { taglineProvider: getLlm('tagline') });
    } catch (err) {
      reply.status(502).send({ error: { code: 'collection_failed', message: (err as Error).message } });
      return null;
    } finally {
      store.close();
    }
  });

  app.get<{ Querystring: { name?: string; limit?: string } }>('/api/v1/topic', async (req, reply) => {
    const name = (req.query.name ?? '').trim();
    if (!name) {
      reply.status(400).send({ error: { code: 'invalid_topic', message: '缺少 name 参数' } });
      return null;
    }
    const store = new Store(DEFAULT_DB_PATH);
    try {
      return await buildTopicView(store, name, {
        token: getToken(),
        taglineProvider: getLlm('tagline'),
        limit: Number(req.query.limit ?? 20) || 20,
      });
    } catch (err) {
      reply.status(502).send({ error: { code: 'topic_failed', message: (err as Error).message } });
      return null;
    } finally {
      store.close();
    }
  });

  // ── 多仓库对比 ────────────────────────────────────────────
  app.post<{ Body: { targets?: string[]; explain?: boolean } }>('/api/v1/compare', async (req, reply) => {
    const raw = Array.isArray(req.body?.targets) ? req.body.targets : [];
    const targets = [...new Set(raw.map((t) => String(t).trim()).filter(Boolean))];

    if (targets.length < 2) {
      reply.status(400).send({ error: { code: 'too_few', message: '至少选择 2 个仓库' } });
      return null;
    }
    if (targets.length > 5) {
      reply.status(400).send({ error: { code: 'too_many', message: '一次最多对比 5 个仓库' } });
      return null;
    }

    const store = new Store(DEFAULT_DB_PATH);
    try {
      const analyses = store.latestAnalysesBy(targets);

      // profile 走 run(llm:null)：只取客观指标，绝不触发解析
      const views = await Promise.all(
        targets.map(async (target) => {
          try {
            return await run(target, { token: getToken(), llm: null });
          } catch {
            return null;
          }
        }),
      );

      const failed = targets.filter((_, i) => !views[i]);
      const usable = views.filter((v) => v !== null);
      if (usable.length < 2) {
        reply.status(502).send({
          error: { code: 'compare_failed', message: `只有 ${usable.length} 个仓库取到了数据，无法对比` },
        });
        return null;
      }

      const input = usable.map((view) => {
        const hit = analyses.get(view.profile.subject.fullName);
        return {
          profile: view.profile,
          brief: (hit?.content ?? null) as never,
          analyzedAt: hit?.analyzedAt || null,
          degraded: hit?.degraded ?? false,
        };
      });

      const comparison = buildComparison(input);
      if (failed.length > 0) {
        comparison.warnings.push(`这些仓库拉取失败，未参与对比：${failed.join('、')}`);
      }

      let summary: string | null = null;
      if (req.body?.explain) {
        const llm = getLlm('compare');
        if (llm?.completeText) {
          try {
            const res = await llm.completeText({
              system: '你是技术选型顾问，只基于给定数据回答。',
              user: comparePrompt(comparison.columns, comparison.rows),
            });
            summary = res.text.trim().slice(0, 800);
          } catch (err) {
            comparison.warnings.push(`总结生成失败：${(err as Error).message}`);
          }
        } else {
          comparison.warnings.push('未配置模型，只有数据对比，没有选型建议');
        }
      }

      return { ...comparison, summary };
    } finally {
      store.close();
    }
  });

  // ── 懂我：口味画像与推荐 ──────────────────────────────────
  app.get('/api/v1/taste', async () => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      return buildTaste(store);
    } finally {
      store.close();
    }
  });

  app.get<{ Querystring: { refresh?: string } }>('/api/v1/recommend', async (req) => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      const result = await recommend(store, { token: getToken(), llm: getLlm('recommend') });
      // 修复细节只进日志：界面展示「裁剪到 81 字」这类信息对用户没有价值
      if (result.repairs.length > 0) {
        req.log.info({ repairs: result.repairs, picked: result.picks.length, source: result.source }, '推荐修复记录');
      }
      // 候选的话题也存下来：用户点「不看」之后，这些话题要能被识别为回避对象
      store.rememberRepoMeta(
        result.picks.map((p) => ({
          fullName: p.fullName,
          topics: p.candidate.topics,
          language: p.candidate.language,
        })),
      );
      return result;
    } finally {
      store.close();
    }
  });

  app.post<{ Body: { fullName?: string; kind?: string } }>('/api/v1/interactions', async (req) => {
    const fullName = req.body?.fullName;
    const kind = req.body?.kind;
    const ALLOWED = new Set(['dismiss', 'open']);
    if (typeof fullName !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(fullName) || typeof kind !== 'string' || !ALLOWED.has(kind)) {
      return { ok: false };
    }
    const store = new Store(DEFAULT_DB_PATH);
    try {
      store.recordInteraction(fullName, kind);
      return { ok: true };
    } finally {
      store.close();
    }
  });

  // ── 导出 PDF ──────────────────────────────────────────────
  app.get<{ Querystring: { target?: string; mode?: string } }>('/api/v1/export/pdf', async (req, reply) => {
    const target = (req.query.target ?? '').trim();
    if (!target) {
      reply.status(400).send({ error: { code: 'invalid_target', message: '缺少 target 参数' } });
      return null;
    }
    if (!findChrome()) {
      reply.status(503).send({
        error: {
          code: 'no_chrome',
          message: '未找到 Chrome / Chromium。可安装 Chrome，或用 GA_CHROME_PATH 指定可执行文件路径',
        },
      });
      return null;
    }

    const mode: PdfMode = req.query.mode === 'full' ? 'full' : 'concise';

    let view: RepoView;
    try {
      view = await load(target, { force: false });
    } catch (err) {
      const mapped = classify(err as HttpError);
      reply.status(mapped.status).send({
        error: { code: 'export_failed', message: (err as Error).message },
      });
      return null;
    }

    const cacheKey = `${view.profile.subject.fullName}:${view.profile.subject.headSha}:${mode}:${PDF_TEMPLATE_VERSION}`;
    const hit = pdfCache.get(cacheKey);
    if (hit && Date.now() - hit.at < PDF_CACHE_TTL) {
      reply.header('x-pdf-cache', 'hit');
      reply.header('x-pdf-outline', hit.hasOutline ? '1' : '0');
      reply.type('application/pdf');
      reply.header(
        'content-disposition',
        `attachment; filename="${view.profile.subject.fullName.replace('/', '-')}-${mode}.pdf"`,
      );
      return reply.send(hit.pdf);
    }

    const warnings: string[] = [...(view.notes ?? [])];

    // 完整版才嵌 README 图片：精简版不含原文，没必要为一堆图片拉长生成时间
    let imageResolver: ((src: string) => string | null) | undefined;
    if (mode === 'full' && view.readme) {
      const { map, warnings: imgWarn } = await prefetchImages(view.readme.images.map((x) => x.src));
      warnings.push(...imgWarn);
      if (map.size > 0) imageResolver = (src) => map.get(src) ?? null;
    }

    const { html } = buildReportHtml(view, {
      mode,
      generatedAt: new Date(),
      ...(imageResolver ? { imageResolver } : {}),
    });

    try {
      const rendered = await htmlToPdf(html, {
        outline: true,
        headerTemplate: PDF_HEADER,
        footerTemplate: PDF_FOOTER,
      });
      warnings.push(...rendered.warnings);

      if (pdfCache.size >= PDF_CACHE_MAX) {
        const oldest = [...pdfCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (oldest) pdfCache.delete(oldest[0]);
      }
      pdfCache.set(cacheKey, { at: Date.now(), pdf: rendered.pdf, hasOutline: rendered.hasOutline, warnings });

      reply.header('x-pdf-cache', 'miss');
      reply.header('x-pdf-outline', rendered.hasOutline ? '1' : '0');
      if (warnings.length > 0) reply.header('x-pdf-warnings', String(warnings.length));
      reply.type('application/pdf');
      reply.header(
        'content-disposition',
        `attachment; filename="${view.profile.subject.fullName.replace('/', '-')}-${mode}.pdf"`,
      );
      return reply.send(rendered.pdf);
    } catch (err) {
      reply.status(502).send({
        error: { code: 'render_failed', message: (err as Error).message },
      });
      return null;
    }
  });

  // ── 技术雷达：历史解析结论的检索与导出 ─────────────────────
  app.get<{ Querystring: { q?: string; label?: string } }>('/api/v1/radar', async (req) => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      const items = store.listAnalyses({ q: req.query.q ?? '', label: req.query.label ?? '' });
      const labels = items.reduce<Record<string, number>>((acc, a) => {
        acc[a.label] = (acc[a.label] ?? 0) + 1;
        return acc;
      }, {});
      return { total: items.length, labels, items };
    } finally {
      store.close();
    }
  });

  app.get<{ Querystring: { q?: string; label?: string } }>('/api/v1/radar/export', async (req, reply) => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      const items = store.listAnalyses({ q: req.query.q ?? '', label: req.query.label ?? '' });
      const md = buildRadarMarkdown(items);
      reply.header('content-type', 'text/markdown; charset=utf-8');
      reply.header('content-disposition', 'attachment; filename="radar.md"');
      return md;
    } finally {
      store.close();
    }
  });

  registerInsights(app, DEFAULT_DB_PATH);

  // ── 巡检与存储 ────────────────────────────────────────────
  app.post('/api/v1/watch/refresh', async () => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      const client = new GhClient({ token: getToken() });
      // force = true：手动触发时忽略 6 小时节流
      return await refreshWatch(client, store, { minAgeMs: 0 });
    } finally {
      store.close();
    }
  });

  app.get('/api/v1/watch', async () => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      const rows = store.listWatchRepos().map((r) => ({
        fullName: r.full_name,
        description: r.description,
        language: r.language,
        stars: r.stars,
        archived: r.archived === 1,
        releaseTag: r.release_tag,
        releaseAt: r.release_at,
        lastCheckedAt: r.last_checked_at,
        baselineAt: r.baseline_at,
      }));
      return { total: rows.length, items: rows };
    } finally {
      store.close();
    }
  });

  app.get('/api/v1/storage', async () => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      return {
        tables: store.storageStats(),
        lastMaintenanceAt: store.getSetting('maintenance_at'),
        backups: listBackups(BACKUP_DIR).map((b) => ({ name: b.file.split('/').pop(), sizeBytes: b.sizeBytes, at: b.at })),
        views: store.viewStats(),
      };
    } finally {
      store.close();
    }
  });

  app.post('/api/v1/storage/prune', async () => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      // 清理前先备份：清理是不可逆的，留一份当日快照再动手
      const backup = backupDatabase(store, BACKUP_DIR, BACKUP_KEEP);
      const res = runMaintenance(store);
      store.setSetting('maintenance_at', new Date().toISOString());
      return { ...res, backup: backup.file.split('/').pop() };
    } finally {
      store.close();
    }
  });

  app.post('/api/v1/storage/backup', async () => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      const res = backupDatabase(store, BACKUP_DIR, BACKUP_KEEP);
      return { file: res.file.split('/').pop(), sizeBytes: res.sizeBytes, deleted: res.deleted.length };
    } finally {
      store.close();
    }
  });

  // ── 搜索补全：输入模糊词时给候选，而不是直接判定为非法目标 ──
  // 描述放在请求体中，不写入 URL；仅显式提交才调用模型。合并重复提交。
  const searches = new Map<string, ReturnType<typeof semanticSearch>>();
  app.post<{ Body: { q?: string } }>('/api/v1/search/semantic', async (req, reply) => {
    const q = typeof req.body?.q === 'string' ? req.body.q.trim() : '';
    if (!q || q.length > MAX_SEARCH_LENGTH) {
      return reply.status(400).send({ error: { code: 'invalid_query', message: `请用 1–${MAX_SEARCH_LENGTH} 个字符描述需求` } });
    }
    try {
      let task = searches.get(q);
      if (!task) {
        task = semanticSearch(q, { token: getToken(), llm: getLlm('search') }).finally(() => searches.delete(q));
        searches.set(q, task);
      }
      return await task;
    } catch (err) {
      return reply.status(502).send({ error: { code: 'search_failed', message: (err as Error).message } });
    }
  });

  app.get<{ Querystring: { q?: string } }>('/api/v1/search', async (req, reply) => {
    const q = (req.query.q ?? '').trim();
    // 长度门槛由前端决定（中文单字有意义，英文单字母是噪音），服务端只挡空查询
    if (q === '') return { items: [] };
    try {
      const items = await searchRepos(q, { token: getToken(), limit: 8 });
      return { items };
    } catch (err) {
      reply.status(502).send({ error: { code: 'search_failed', message: (err as Error).message } });
      return null;
    }
  });

  // 按需把 README 原文翻成中文。结果按 blob sha 缓存，同一版本只翻一次。
  app.post<{ Querystring: { target?: string } }>('/api/v1/translate', async (req, reply) => {
    const target = (req.query.target ?? '').trim();
    if (!target) {
      reply.status(400).send({ error: { code: 'invalid_target', message: '缺少 target 参数' } });
      return null;
    }
    const translator = getLlm('translate');
    if (!translator) {
      reply.status(503).send({ error: { code: 'no_llm', message: '未配置模型，无法翻译' } });
      return null;
    }

    // llm: null 让 run 只做抓取（走缓存），不触发任何解析调用
    const view = await run(target, { token: getToken(), llm: null });
    if (!view.readme) {
      reply.status(404).send({ error: { code: 'no_readme', message: '该仓库没有 README' } });
      return null;
    }

    const store = new Store(DEFAULT_DB_PATH);
    try {
      const repoId = store.repoIdByName(view.profile.subject.fullName);
      const blobSha = view.profile.subject.readmeBlobSha;
      if (repoId === null || !blobSha) {
        reply.status(409).send({ error: { code: 'not_cached', message: '请先打开一次该仓库' } });
        return null;
      }

      const cached = store.getTranslation(repoId, blobSha, TRANSLATE_PROMPT_VERSION);
      if (cached) return { text: cached.text, cached: true, model: cached.model };

      const result = await translateMarkdown(view.readme.text, translator);

      // 只有全部块都成功才缓存。半成品缓存下来会让用户永远看到中英混排，
      // 而且他以为「翻译好了」——不如不缓存，下次重试。
      if (result.failedChunks === 0) {
        store.saveTranslation(repoId, blobSha, TRANSLATE_PROMPT_VERSION, result.text, result.model);
      }

      return {
        text: result.text,
        cached: false,
        model: result.model,
        failedChunks: result.failedChunks,
        translatedChunks: result.translatedChunks,
      };
    } finally {
      store.close();
    }
  });

  // ── 本地收藏（关注）：只存本地，不碰 GitHub ──────────────
  app.get('/api/v1/bookmarks', async () => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      const items = store.listBookmarks();
      // 描述来自巡检表：之前这里传 null 去算缓存键，结果 tagline 永远是空的
      const taglines = await ensureTaglines(
        items.map((it) => {
          const w = store.getWatchRepo(it.fullName);
          return { fullName: it.fullName, description: w?.description ?? null, primaryLanguage: w?.language ?? null };
        }),
        { store, provider: null },
      );

      return {
        items: items.map((it) => {
          const w = store.getWatchRepo(it.fullName);
          return {
            ...it,
            description: w?.description ?? null,
            language: w?.language ?? null,
            stars: w?.stars ?? null,
            releaseTag: w?.release_tag ?? null,
            releaseAt: w?.release_at ?? null,
            archived: w?.archived === 1,
            lastCheckedAt: w?.last_checked_at ?? null,
            tagline: taglines.get(it.fullName) ?? null,
          };
        }),
        total: store.countBookmarks(),
      };
    } finally {
      store.close();
    }
  });

  app.get<{ Querystring: { target?: string } }>('/api/v1/bookmarks/status', async (req, reply) => {
    const target = (req.query.target ?? '').trim();
    if (!target) {
      reply.status(400).send({ error: { code: 'invalid_target', message: '缺少 target 参数' } });
      return null;
    }
    const store = new Store(DEFAULT_DB_PATH);
    try {
      return { bookmarked: store.isBookmarked(target) };
    } finally {
      store.close();
    }
  });

  for (const [method, on] of [['PUT', true], ['DELETE', false]] as const) {
    app.route<{ Params: { owner: string; name: string } }>({
      method,
      url: '/api/v1/bookmarks/:owner/:name',
      handler: async (req) => {
        const store = new Store(DEFAULT_DB_PATH);
        const fullName = `${req.params.owner}/${req.params.name}`;
        try {
          store.recordInteraction(fullName, on ? 'bookmark' : 'unbookmark');
          if (on) store.addBookmark(fullName);
          else {
            store.removeBookmark(fullName);
            store.dropWatchIfUnwatched(fullName);
          }
          return { bookmarked: store.isBookmarked(fullName) };
        } finally {
          store.close();
        }
      },
    });
  }

  // ── 标星（GitHub stars）─────────────────────────────────
  // 必须走运行时配置：设置页里开的开关要能即时生效，不能只看启动时的 env
  const allowWrite = () => readConfig().allowWrite;

  app.get('/api/v1/stars', async (req) => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      const items = store.listStars(500);
      // provider 传 null：只取已有缓存，绝不在这里触发模型调用。
      // 打开列表就烧掉几十次调用是很坏的默认行为。
      const cached = await ensureTaglines(
        items.map((it) => ({ fullName: it.fullName, description: it.description, primaryLanguage: it.language })),
        { store, provider: null },
      );
      return {
        writeEnabled: allowWrite(),
        items: items.map((it) => ({ ...it, tagline: cached.get(it.fullName) ?? null })),
      };
    } finally {
      store.close();
    }
  });

  app.post<{ Querystring: { taglines?: string } }>('/api/v1/stars/sync', async (req) => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      const client = new GhClient({ token: getToken() });
      const result = await syncStars(client, store);

      // 可选：顺手给前 N 个缺中文一句话的仓库补标签（用快模型，批量并行）
      const wantTaglines = Number(req.query.taglines ?? 0);
      if (wantTaglines > 0) {
        const needles = store
          .listStars(wantTaglines)
          .map((it) => ({ fullName: it.fullName, description: it.description, primaryLanguage: it.language }));
        await ensureTaglines(needles, { store, provider: getLlm('tagline') });
      }

      return result;
    } finally {
      store.close();
    }
  });

  // 给收藏列表补中文一句话：只处理前 limit 个，按需触发
  app.post<{ Querystring: { limit?: string } }>('/api/v1/stars/taglines', async (req) => {
    const limit = Math.min(Math.max(Number(req.query.limit ?? 40) || 40, 1), 200);
    const store = new Store(DEFAULT_DB_PATH);
    try {
      const items = store.listStars(limit);
      await ensureTaglines(
        items.map((it) => ({ fullName: it.fullName, description: it.description, primaryLanguage: it.language })),
        { store, provider: getLlm('tagline') },
      );
      return { updated: items.length };
    } finally {
      store.close();
    }
  });

  app.get<{ Querystring: { target?: string } }>('/api/v1/stars/status', async (req, reply) => {
    const target = (req.query.target ?? '').trim();
    if (!target) {
      reply.status(400).send({ error: { code: 'invalid_target', message: '缺少 target 参数' } });
      return null;
    }
    const store = new Store(DEFAULT_DB_PATH);
    try {
      return { starred: store.isStarred(target), writeEnabled: allowWrite() };
    } finally {
      store.close();
    }
  });

  for (const [method, starred] of [['PUT', true], ['DELETE', false]] as const) {
    app.route<{ Params: { owner: string; name: string } }>({
      method,
      url: '/api/v1/stars/:owner/:name',
      handler: async (req, reply) => {
        const store = new Store(DEFAULT_DB_PATH);
        try {
          const client = new GhClient({ token: getToken() });
          const result = await setStar(
            client,
            store,
            { owner: req.params.owner, name: req.params.name },
            starred,
            allowWrite(),
          );
          if (!result.ok) reply.status(403);
          if (result.ok) {
            store.recordInteraction(`${req.params.owner}/${req.params.name}`, starred ? 'star' : 'unstar');
            if (!starred) store.dropWatchIfUnwatched(`${req.params.owner}/${req.params.name}`);
          }
          return result;
        } finally {
          store.close();
        }
      },
    });
  }

  // ── 文件树与文件内容 ──────────────────────────────────────
  app.get<{ Querystring: { target?: string; refresh?: string } }>('/api/v1/tree', async (req, reply) => {
    const target = (req.query.target ?? '').trim();
    if (!target) {
      reply.status(400).send({ error: { code: 'invalid_target', message: '缺少 target 参数' } });
      return null;
    }

    const key = target.toLowerCase();
    const hit = treeCache.get(key);
    if (hit && req.query.refresh !== '1' && Date.now() - hit.at < TREE_TTL_MS) {
      return hit.value;
    }

    const { owner, name } = resolveTarget(target);
    const client = new GhClient({ token: getToken() });
    const repo = await client.getRepo(owner, name);
    const branch = repo.default_branch || 'main';
    const tree = await client.getTree(owner, name, branch);

    if (!tree) {
      reply.status(502).send({ error: { code: 'tree_unavailable', message: 'GitHub 未返回文件树' } });
      return null;
    }

    const value = {
      ref: branch,
      truncated: tree.truncated,
      total: tree.entries.length,
      entries: tree.entries.map((e) => ({ path: e.path, type: e.type === 'tree' ? 'dir' : 'file', size: e.size ?? null })),
    };
    treeCache.set(key, { at: Date.now(), value });
    return value;
  });

  app.get<{ Querystring: { target?: string; path?: string; ref?: string } }>('/api/v1/file', async (req, reply) => {
    const target = (req.query.target ?? '').trim();
    const path = (req.query.path ?? '').trim();
    if (!target || !path) {
      reply.status(400).send({ error: { code: 'invalid_target', message: '缺少 target 或 path 参数' } });
      return null;
    }
    // 只允许仓库内相对路径
    if (path.startsWith('/') || path.split('/').includes('..')) {
      reply.status(400).send({ error: { code: 'invalid_path', message: '非法路径' } });
      return null;
    }

    const { owner, name } = resolveTarget(target);
    const client = new GhClient({ token: getToken() });
    const file = await client.getFileContent(owner, name, path, req.query.ref || 'HEAD');

    if (!file) {
      reply.status(415).send({
        error: { code: 'not_text', message: '该文件不是可读文本，或体积超过 1MB' },
      });
      return null;
    }
    return { path, sizeKb: file.sizeKb, text: file.text.slice(0, 200_000) };
  });

  // ── 收件箱与订阅 ───────────────────────────────────────────
  app.get<{ Querystring: { limit?: string } }>('/api/v1/inbox', async (req) => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      const limit = Math.min(Math.max(Number(req.query.limit ?? 30) || 30, 1), 100);
      return { unread: store.unreadCount(), items: store.listNotifications(limit) };
    } finally {
      store.close();
    }
  });

  app.post('/api/v1/inbox/read', async () => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      return { marked: store.markAllRead() };
    } finally {
      store.close();
    }
  });

  // RSS：零配置的推送通道，任何阅读器都能订阅
  app.get('/api/v1/feed.xml', async (req, reply) => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      const items = store.listNotifications(60);
      const base = process.env['GA_PUBLIC_URL'] ?? `http://127.0.0.1:${process.env['GA_PORT'] ?? 8787}`;
      const xml = buildRss(items, {
        title: 'RepoSwell · GitHub 热门动态',
        link: base,
        selfUrl: `${base}/api/v1/feed.xml`,
        description: 'GitHub Trending 新进榜与涨幅异常，中文一句话定位',
      });
      reply.header('content-type', 'application/rss+xml; charset=utf-8');
      return xml;
    } finally {
      store.close();
    }
  });

  // 空态数据源：没有它，首屏就是一张白纸——这是设计稿里写明了却没实现的空态。
  app.get('/api/v1/recent', async () => {
    const store = new Store(DEFAULT_DB_PATH);
    try {
      return { items: store.recent(8) };
    } finally {
      store.close();
    }
  });

  app.get<{ Params: { owner: string; name: string }; Querystring: RefreshQuery }>(
    '/api/v1/repos/:owner/:name',
    async (req) => {
      const { owner, name } = req.params;
      return load(`${owner}/${name}`, { force: shouldRefresh(req.query) });
    },
  );

  // 兼容旧版强制解析入口
  app.post<{ Params: { owner: string; name: string } }>(
    '/api/v1/repos/:owner/:name/brief',
    async (req) => {
      const { owner, name } = req.params;
      return load(`${owner}/${name}`, { force: true });
    },
  );

  /**
   * SSE 进度流。前端据此显示真实阶段，而不是用定时器假装在做事。
   * 用 query 传 target 而非路径两段，避免把 owner/name 的校验逻辑复制一遍。
   */
  app.get<{ Querystring: { target?: string } & RefreshQuery }>(
    '/api/v1/stream',
    async (req, reply) => {
      const target = (req.query.target ?? '').trim();
      if (!target) {
        reply.status(400).send({ error: { code: 'invalid_target', message: '缺少 target 参数' } });
        return;
      }

      reply.raw.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });

      let closed = false;
      const send = (event: string, data: unknown) => {
        if (closed) return;
        reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      req.raw.on('close', () => {
        closed = true;
      });

      try {
        const view = await load(target, {
          force: shouldRefresh(req.query),
          onStage: (stage) => send('stage', { stage }),
          onPartial: (partial) => send('profile', partial),
        });
        send('done', view);
      } catch (err) {
        const { code } = classify(err as HttpError);
        send('failed', { code, message: (err as Error).message });
      } finally {
        closed = true;
        reply.raw.end();
      }
    },
  );

  // 与 SSE 等价的非流式入口：EventSource 不可用时由前端降级调用，也方便 curl/agent。
  app.get<{ Querystring: { target?: string } & RefreshQuery }>(
    '/api/v1/view',
    async (req, reply) => {
      const target = (req.query.target ?? '').trim();
      if (!target) {
        reply.status(400).send({ error: { code: 'invalid_target', message: '缺少 target 参数' } });
        return null;
      }
      return load(target, {
        force: shouldRefresh(req.query),
      });
    },
  );

  // 路径段数不对时给出可判定的 400，而不是让框架回一个「Route not found」的 404——
  // 对 agent 而言，404 意味着「资源不存在」，400 意味着「你的输入有问题」，两者处理方式完全不同。
  app.all('/api/v1/repos/*', async (_req, reply) => {
    reply.status(400).send({
      error: { code: 'invalid_target', message: '目标需要形如 owner/repo 或完整 GitHub 地址' },
    });
  });

  async function load(
    target: string,
    o: {
      force: boolean;
      onStage?: (stage: RunStage) => void;
      onPartial?: (partial: RepoView) => void;
    },
  ): Promise<RepoView> {
    const key = `${target}|${o.force}`;
    const existing = inFlight.get(key);
    if (existing) return existing;

    const task = run(target, {
      token: getToken(),
      llm: getLlm('analysis'),
      force: o.force,
      ...(o.onStage ? { onStage: o.onStage } : {}),
      ...(o.onPartial ? { onPartial: o.onPartial } : {}),
    }).then((view) => {
      // 后台页签、PDF 和复用缓存不代表读过项目。open 仅由可见详情上报。
      try {
        const store = new Store(DEFAULT_DB_PATH);
        try {
          const fullName = view.profile.subject.fullName;
          if (view.brief && !view.brief.provenance.cacheHit && !view.partial) store.recordInteraction(fullName, 'analyze');
          // 记住话题/语言：之后即使取消标星，口味画像仍知道这个仓库属于什么方向
          store.rememberRepoMeta([
            {
              fullName,
              topics: view.profile.facts.topics ?? [],
              language: view.profile.facts.language ?? null,
            },
          ]);
        } finally {
          store.close();
        }
      } catch {
        // 埋点失败绝不影响主流程
      }
      return view;
    }).finally(() => inFlight.delete(key));

    inFlight.set(key, task);
    return task;
  }

  return app;
}

const isMain = process.argv[1]?.endsWith('server/src/index.ts');
if (isMain) {
  const port = Number(process.env['GA_PORT'] ?? 8787);
  const app = buildServer({ logger: true });

  app.listen({ port, host: '127.0.0.1' })
    .then(() => {
      if (process.env['GA_SCHEDULER'] === 'off') {
        app.log.info('调度器已禁用（GA_SCHEDULER=off）');
        return;
      }
      // 调度器跑在请求之外，这里自己读配置（每次调用都重读，设置改了即时生效）
      // 启动时先做一次备份：程序刚起来是数据最完整、风险最低的时刻
      try {
        const store = new Store(DEFAULT_DB_PATH);
        try {
          const b = backupDatabase(store, BACKUP_DIR, BACKUP_KEEP);
          app.log.info(`已备份数据库：${b.file}（${(b.sizeBytes / 1048576).toFixed(1)}MB）`);
        } finally {
          store.close();
        }
      } catch (err) {
        app.log.error(`启动备份失败：${(err as Error).message}`);
      }

      startScheduler({
        getProvider: () => makeProvider(readConfig(), 'tagline'),
        getToken: () => readConfig().githubToken,
        backupDir: BACKUP_DIR,
        log: (m) => app.log.info(m),
      });
    })
    .catch((err) => {
      app.log.error(err);
      process.exit(1);
    });
}
