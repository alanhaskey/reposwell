/**
 * 数据维护：只做确定有收益的事，不碰任何「不可再生」的数据。
 *
 *   1. 榜单明细降采样（90 天前 → 按天聚合，然后删明细）
 *   2. 过期抓取缓存（TTL 外的东西永远用不上）
 *   3. 已读通知（保留 30 天，够回看了）
 *   4. 每仓只留最近 3 个版本的解析结果
 *   5. 产品使用统计保留最近 90 个自然日
 *
 * 这些操作都是幂等的，重复跑不会累积副作用。
 */
import type { Store } from '../db/store.ts';

export interface MaintenanceOptions {
  trendKeepDays?: number;
  fetchCacheTtlMs?: number;
  notificationKeepDays?: number;
  briefVersionsPerRepo?: number;
}

export interface MaintenanceResult {
  trendRolledUp: number;
  trendDeleted: number;
  fetchCacheDeleted: number;
  notificationsDeleted: number;
  briefsDeleted: number;
  /** 已不关注却还留着巡检基线的仓库数 */
  orphanWatchesDeleted: number;
}

export function runMaintenance(store: Store, opts: MaintenanceOptions = {}): MaintenanceResult {
  const trendKeepDays = opts.trendKeepDays ?? 90;
  const ttl = opts.fetchCacheTtlMs ?? 30 * 60 * 1000;
  const notifyDays = opts.notificationKeepDays ?? 30;
  const briefVersions = opts.briefVersionsPerRepo ?? 3;

  store.pruneMetrics();
  const trend = store.rollupAndPruneTrend(trendKeepDays);

  return {
    trendRolledUp: trend.rolledUp,
    trendDeleted: trend.deleted,
    fetchCacheDeleted: store.pruneExpiredFetchCache(ttl),
    notificationsDeleted: store.pruneOldNotifications(notifyDays),
    briefsDeleted: store.pruneOldBriefs(briefVersions),
    orphanWatchesDeleted: store.pruneOrphanWatchRepos(),
  };
}
