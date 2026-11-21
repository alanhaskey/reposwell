/**
 * 客观指标计算。纯函数，零 IO，可单测。
 * 这里算出的数字是 profile 的唯一来源——brief 里不允许再出现同类数字。
 */

export interface PriorSnapshot {
  stars: number;
  takenAt: string;
}

/** participation 是 52 周数组（旧→新）。取最后 13 周折算成「次/周」。 */
export function commitPerWeek90(participation: readonly number[] | null): number | null {
  if (!participation || participation.length === 0) return null;
  const weeks = Math.min(13, participation.length);
  const tail = participation.slice(participation.length - weeks);
  const total = tail.reduce((sum, n) => sum + n, 0);
  return Number((total / weeks).toFixed(1));
}

/** 回退口径：since 之后的总提交数 / 13 周（上限 100，超出则低估）。 */
export function commitPerWeekFromCount(count: number | null): number | null {
  if (count === null) return null;
  return Number((count / 13).toFixed(1));
}

/** 相邻 release 间隔的中位数（天）。不足 2 个 release 时为 null——不猜。 */
export function releaseCadenceDays(releases: readonly { publishedAt: string }[]): number | null {
  if (releases.length < 2) return null;
  const times = releases
    .map((r) => Date.parse(r.publishedAt))
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b);
  if (times.length < 2) return null;
  const gaps: number[] = [];
  for (let i = 1; i < times.length; i++) gaps.push((times[i]! - times[i - 1]!) / 86_400_000);
  gaps.sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  const median = gaps.length % 2 === 0 ? (gaps[mid - 1]! + gaps[mid]!) / 2 : gaps[mid]!;
  return Number(median.toFixed(1));
}

/**
 * 星标增速。没有 30 天前的快照就是 null——首次运行永远拿不到这个数，
 * 硬编一个「估算」会让用户拿它做判断，比留空危险得多。
 */
export function starsPerDay30(current: number, prior: PriorSnapshot | null, now = Date.now()): number | null {
  if (!prior) return null;
  const priorAt = Date.parse(prior.takenAt);
  if (!Number.isFinite(priorAt)) return null;
  const days = (now - priorAt) / 86_400_000;
  if (days < 7 || days > 400) return null; // 太近噪音大，太远不可比
  return Number(((current - prior.stars) / days).toFixed(2));
}
