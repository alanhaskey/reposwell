/**
 * 从一次趋势快照里挑出「值得打断用户」的少数几条。
 *
 * 为什么需要这一层：一天十几个新进榜，全推等于没推。通知的价值在于稀缺性，
 * 所以这里做的是**筛选与排序**，而不是转发。
 *
 * 口径刻意简单可解释（用户能自己核对）：
 *   候选 = 新进榜 或 当日涨幅达到阈值
 *   分数 = 涨幅 + (新进加权) + (名次靠前加权)
 * 取前 N 条。
 */
import type { TrendPeriod } from '../github/trending.ts';

export type HighlightKind = 'new_entrant' | 'surge';

export interface HighlightSource {
  fullName: string;
  rank: number;
  starsPeriod: number | null;
  change: string;
  tagline: string | null;
}

export interface Highlight {
  kind: HighlightKind;
  period: TrendPeriod;
  fullName: string;
  dedupeKey: string;
  rank: number;
  starsPeriod: number | null;
  tagline: string | null;
  score: number;
}

export interface HighlightOptions {
  /** 每批最多推几条。默认 4。 */
  limit?: number;
  /** 「涨幅显著」的阈值（当日新增 star）。默认 200。 */
  minStarsPeriod?: number;
  /**
   * 是否推送「涨幅显著」。默认关。
   * 实测这类通知占全部通知的三分之二，而真正被认真看的是「新进」和「新发布」。
   */
  includeSurge?: boolean;
  /** 用于生成去重日期键，便于测试固定时间。 */
  now?: Date;
}

const NEW_ENTRANT_BONUS = 150;
const RANK_WEIGHT = 5;

export function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function deriveHighlights(
  rows: readonly HighlightSource[],
  period: TrendPeriod,
  opts: HighlightOptions = {},
): Highlight[] {
  const limit = opts.limit ?? 4;
  const minStarsPeriod = opts.minStarsPeriod ?? 200;
  const includeSurge = opts.includeSurge ?? false;
  const key = dayKey(opts.now ?? new Date());

  const scored = rows
    .filter((r) => r.change === 'new' || (includeSurge && (r.starsPeriod ?? 0) >= minStarsPeriod))
    .map((r) => {
      const stars = r.starsPeriod ?? 0;
      const kind: HighlightKind = r.change === 'new' ? 'new_entrant' : 'surge';
      const score = stars + (kind === 'new_entrant' ? NEW_ENTRANT_BONUS : 0) + Math.max(0, 18 - r.rank) * RANK_WEIGHT;
      return {
        kind,
        period,
        fullName: r.fullName,
        dedupeKey: `${period}:${r.fullName}:${kind}:${key}`,
        rank: r.rank,
        starsPeriod: r.starsPeriod,
        tagline: r.tagline,
        score,
      } satisfies Highlight;
    });

  // 同一仓库只保留分数最高的一条，避免「新进」和「涨幅」同时推两次
  const best = new Map<string, Highlight>();
  for (const item of scored) {
    const prev = best.get(item.fullName);
    if (!prev || item.score > prev.score) best.set(item.fullName, item);
  }

  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}
