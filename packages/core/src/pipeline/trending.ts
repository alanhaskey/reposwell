/**
 * 动态流：抓榜 → 存快照 → 算差分。
 *
 * 产品判断：列表 ≠ 动态。每小时一份榜单，重复度极高；真正的价值在「今天新进来的、
 * 掉出去的、名次动了的」。所以数据骨架是 批次(快照) + 差分，而不是「今天的榜」。
 * GitHub 不保留 Trending 历史，这份时间序列只能自己攒——越早开始越值钱。
 */
import { fetchTrending, type TrendItem, type TrendPeriod } from '../github/trending.ts';
import { normalizeTopic, searchTopicRepos } from '../github/search.ts';
import type { Store } from '../db/store.ts';
import type { LlmProvider } from '../llm/provider.ts';
import { ensureTaglines } from './tagline.ts';
import { deriveHighlights, type Highlight, type HighlightOptions } from '../rules/highlights.ts';

export type TrendChange = 'new' | 'up' | 'down' | 'same';

export interface TrendingRow {
  rank: number;
  fullName: string;
  description: string | null;
  tagline: string | null;
  primaryLanguage: string | null;
  stars: number | null;
  forks: number | null;
  starsPeriod: number | null;
  change: TrendChange;
  prevRank: number | null;
}

export interface TrendingView {
  period: TrendPeriod;
  language: string;
  batchAt: string | null;
  previousAt: string | null;
  items: TrendingRow[];
  /** 从上一批次掉出榜单的仓库——「掉出」往往比「新进」更值得看一眼。 */
  dropped: { fullName: string; prevRank: number }[];
  notes: string[];
  /** 本次抓取新产生的提醒（只有真抓取时才可能有值）。 */
  highlights: Highlight[];
}

export interface TrendingOptions {
  period?: TrendPeriod;
  language?: string;
  refresh?: boolean;
  ttlMs?: number;
  token?: string | undefined;
  /** 仅用于「中文一句话」这种轻任务——可以传快模型，不必占用判断用的强模型。 */
  taglineProvider?: LlmProvider | null;
  /** 通知筛选口径（阈值、条数）。 */
  highlight?: HighlightOptions;
  /**
   * 差分基线的最大回溯窗口之外的最小间隔。
   * 默认：日榜 6 小时、周榜 24 小时、月榜 72 小时。测试可传 0。
   */
  baselineGapMs?: number;
}

const DEFAULT_TREND_TTL_MS = 20 * 60 * 1000;

export async function buildTrendingView(store: Store, opts: TrendingOptions = {}): Promise<TrendingView> {
  const period = opts.period ?? 'daily';
  const language = opts.language ?? '';
  const notes: string[] = [];

  const latest = store.latestTrendBatch(period, language);
  const ageMs = latest ? Date.now() - Date.parse(latest.takenAt) : Number.POSITIVE_INFINITY;
  const ttl = opts.ttlMs ?? DEFAULT_TREND_TTL_MS;
  const stale = !latest || !Number.isFinite(ageMs) || ageMs > ttl;

  let fetched = false;

  if (opts.refresh || stale) {
    try {
      const items = await fetchTrending({ period, language, token: opts.token });
      store.saveTrendBatch(period, language, items.map(toBatchItem));
      fetched = true;
    } catch (err) {
      // 抓取失败不清空已有快照——用上一次的结果继续服务，并如实说明
      notes.push(`${(err as Error).message}${latest ? '；展示上一次成功抓取的快照' : ''}`);
      if (!latest) throw err;
    }
  }

  const batch = store.latestTrendBatch(period, language);
  if (!batch) {
    return { period, language, batchAt: null, previousAt: null, items: [], dropped: [], notes, highlights: [] };
  }

  const current = store.trendBatchRows(batch.batchId);
  // 对比基线至少要早这么久，否则「较上次」只是在比较几分钟内的两次抓取
  const minGapMs = opts.baselineGapMs
    ?? (period === 'daily' ? 6 * 3600_000 : period === 'weekly' ? 24 * 3600_000 : 72 * 3600_000);
  const prev = store.previousTrendBatch(period, language, batch.takenAt, minGapMs);
  const prevRows = prev ? store.trendBatchRows(prev.batchId) : [];
  const prevRank = new Map(prevRows.map((r) => [r.full_name, r.rank]));

  const items: TrendingRow[] = current.map((row) => {
    const before = prevRank.get(row.full_name) ?? null;
    let change: TrendChange = 'same';
    if (before === null) change = 'new';
    else if (row.rank < before) change = 'up';
    else if (row.rank > before) change = 'down';

    return {
      rank: row.rank,
      fullName: row.full_name,
      description: row.description,
      tagline: null,
      primaryLanguage: row.primary_language,
      stars: row.stars,
      forks: row.forks,
      starsPeriod: row.stars_period,
      change,
      prevRank: before,
    };
  });

  const currentNames = new Set(items.map((i) => i.fullName));
  const dropped = prevRows
    .filter((r) => !currentNames.has(r.full_name))
    .map((r) => ({ fullName: r.full_name, prevRank: r.rank }));

  const taglines = await ensureTaglines(
    items.map((i) => ({ fullName: i.fullName, description: i.description, primaryLanguage: i.primaryLanguage })),
    { store, provider: opts.taglineProvider ?? null },
  );
  for (const item of items) item.tagline = taglines.get(item.fullName) ?? null;

  // 只在真正抓了新批次时生成提醒：读缓存不该反复打扰用户
  let highlights: Highlight[] = [];
  if (fetched) {
    highlights = deriveHighlights(
      items.map((i) => ({
        fullName: i.fullName,
        rank: i.rank,
        starsPeriod: i.starsPeriod,
        change: i.change,
        tagline: i.tagline,
      })),
      period,
      opts.highlight ?? {},
    );
    store.addNotifications(
      highlights.map((h) => ({
        kind: h.kind,
        period: h.period,
        fullName: h.fullName,
        dedupeKey: h.dedupeKey,
        rank: h.rank,
        starsPeriod: h.starsPeriod,
        tagline: h.tagline,
        score: h.score,
      })),
    );
  }

  return {
    period,
    language,
    batchAt: batch.takenAt,
    previousAt: prev?.takenAt ?? null,
    items,
    dropped,
    notes,
    highlights,
  };
}

function toBatchItem(item: TrendItem) {
  return {
    fullName: item.fullName,
    description: item.description,
    primaryLanguage: item.primaryLanguage,
    stars: item.stars,
    forks: item.forks,
    starsPeriod: item.starsPeriod,
  };
}

export interface TopicView {
  topic: string;
  items: TrendingRow[];
  notes: string[];
}

/**
 * 话题下的仓库。与榜单共用同一套行结构，前端可以直接复用渲染。
 * 话题不是时间序列，所以没有差分——change 恒为 same。
 */
export async function buildTopicView(
  store: Store,
  topic: string,
  opts: { token?: string | undefined; taglineProvider?: LlmProvider | null; limit?: number } = {},
): Promise<TopicView> {
  const repos = await searchTopicRepos(topic, { token: opts.token, limit: opts.limit ?? 20 });
  const notes: string[] = [];
  if (repos.length === 0) notes.push(`话题「${topic}」下没有找到仓库`);

  const taglines = await ensureTaglines(
    repos.map((r) => ({ fullName: r.fullName, description: r.description, primaryLanguage: r.language })),
    { store, provider: opts.taglineProvider ?? null },
  );

  const items: TrendingRow[] = repos.map((r, i) => ({
    rank: i + 1,
    fullName: r.fullName,
    description: r.description,
    tagline: taglines.get(r.fullName) ?? null,
    primaryLanguage: r.language,
    stars: r.stars,
    forks: null,
    starsPeriod: null,
    change: 'same',
    prevRank: null,
  }));

  return { topic: normalizeTopic(topic), items, notes };
}
