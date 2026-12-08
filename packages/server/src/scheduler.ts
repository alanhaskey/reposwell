/**
 * 进程内调度器。
 *
 * 用户的原话是「每小时或每天自动去搜集」——如果只在打开页面时才抓，那不叫助手，
 * 叫懒加载。这里让服务常驻时自己攒时间序列，并且日/周榜并行抓。
 *
 * 幂等口径：不是"跑过一次就别跑"，而是「当前批次是否足够新」。
 * 这样进程重启、手动刷新、定时触发三种来源不会互相打架。
 */
import { buildTrendingView, refreshWatch, runMaintenance, backupDatabase, GhClient, Store, DEFAULT_DB_PATH } from '@ga/core';
import type { LlmProvider, TrendPeriod, TrendingView } from '@ga/core';
import { postWebhook } from './webhook.ts';

export interface SchedulerOptions {
  /**
   * 轻任务模型（一句话定位）的**取用函数**而不是实例。
   * 用函数是为了让设置页改完 API key 后，下一轮调度就用新配置——
   * 启动时把 provider 固定住会让改配置的人以为没生效。
   */
  getProvider?: () => LlmProvider | null;
  getToken?: () => string;
  /** 日榜最短刷新间隔，默认 2 小时。 */
  dailyEveryMs?: number;
  /** 周榜最短刷新间隔，默认 6 小时。 */
  weeklyEveryMs?: number;
  /** 轮询间隔，默认 5 分钟。 */
  tickMs?: number;
  /** 单仓库巡检最短间隔，默认 6 小时。 */
  watchEveryMs?: number;
  /** 维护任务间隔，默认 24 小时。 */
  maintenanceEveryMs?: number;
  /** 备份目录。 */
  backupDir?: string;
  log?: (message: string) => void;
}

const MINUTE = 60_000;

export function startScheduler(opts: SchedulerOptions = {}): () => void {
  const dailyEvery = opts.dailyEveryMs ?? 2 * 60 * MINUTE;
  const weeklyEvery = opts.weeklyEveryMs ?? 6 * 60 * MINUTE;
  const tick = opts.tickMs ?? 5 * MINUTE;
  const watchEvery = opts.watchEveryMs ?? 6 * 60 * MINUTE;
  const maintenanceEvery = opts.maintenanceEveryMs ?? 24 * 60 * MINUTE;
  const log = opts.log ?? ((m: string) => console.log(`[scheduler] ${m}`));

  let inFlight = false;
  let closed = false;

  const due = (period: TrendPeriod, everyMs: number, store: Store): boolean => {
    const latest = store.latestTrendBatch(period, '');
    if (!latest) return true;
    const age = Date.now() - Date.parse(latest.takenAt);
    return !Number.isFinite(age) || age > everyMs;
  };

  const runOnce = async () => {
    if (inFlight || closed) return;
    inFlight = true;
    try {
      const store = new Store(DEFAULT_DB_PATH);
      let daily = false;
      let weekly = false;
      try {
        daily = due('daily', dailyEvery, store);
        weekly = due('weekly', weeklyEvery, store);
      } finally {
        store.close();
      }

      // 巡检自身按仓库节流（minAge），所以每轮都调用是安全的
      const tasks: Promise<void>[] = [];

      tasks.push(
        (async () => {
          const s = new Store(DEFAULT_DB_PATH);
          try {
            const client = new GhClient({ token: opts.getToken?.() });
            const res = await refreshWatch(client, s, { minAgeMs: watchEvery });
            if (res.newReleases.length > 0 || res.newlyArchived.length > 0) {
              log(
                `巡检：${res.newReleases.length} 个新发布` +
                  (res.newReleases.length ? `（${res.newReleases.slice(0, 3).map((r) => `${r.fullName}@${r.tag}`).join(', ')}）` : '') +
                  `，${res.newlyArchived.length} 个归档；检查 ${res.checked} / 未变 ${res.notModified} / 跳过 ${res.skipped}`,
              );
            }
          } catch (err) {
            log(`巡检失败：${(err as Error).message}`);
          } finally {
            s.close();
          }
        })(),
      );

      // 日榜与周榜互不依赖，并行抓
      for (const [period, need] of [['daily', daily], ['weekly', weekly]] as [TrendPeriod, boolean][]) {
        if (!need) continue;
        tasks.push(
          (async () => {
            const s = new Store(DEFAULT_DB_PATH);
            try {
              const view = await buildTrendingView(s, {
                period,
                refresh: true,
                token: opts.getToken?.(),
                taglineProvider: opts.getProvider?.() ?? null,
              });
              const fresh = view.items.filter((i) => i.change === 'new').length;
              log(`${period} 已更新：${view.items.length} 条，新进 ${fresh}，掉出 ${view.dropped.length}`);

              if (view.highlights.length > 0) {
                log(`产生 ${view.highlights.length} 条提醒：${view.highlights.map((h) => h.fullName).join(', ')}`);
                await deliver(period, view);
              }
            } catch (err) {
              log(`${period} 抓取失败：${(err as Error).message}`);
            } finally {
              s.close();
            }
          })(),
        );
      }

      await Promise.allSettled(tasks);

      // 维护：按 settings 里记录的上次时间判断是否到期，重启不会重置
      try {
        const s = new Store(DEFAULT_DB_PATH);
        try {
          const last = s.getSetting('maintenance_at');
          const age = last ? Date.now() - Date.parse(last) : Number.POSITIVE_INFINITY;
          if (!Number.isFinite(age) || age > maintenanceEvery) {
            // 先备份再清理：清理不可逆，且这是唯一一份数据
            let backupNote = '';
            if (opts.backupDir) {
              try {
                const b = backupDatabase(s, opts.backupDir, 7);
                backupNote = `，已备份 ${b.file.split('/').pop()}（${(b.sizeBytes / 1048576).toFixed(1)}MB，删旧 ${b.deleted.length}）`;
              } catch (err) {
                backupNote = `，备份失败：${(err as Error).message}`;
              }
            }
            const res = runMaintenance(s);
            s.setSetting('maintenance_at', new Date().toISOString());
            log(
              `维护完成：榜单明细降采样 ${res.trendRolledUp}、删除 ${res.trendDeleted}；` +
                `过期缓存 ${res.fetchCacheDeleted}；旧通知 ${res.notificationsDeleted}；旧解析 ${res.briefsDeleted}；` +
                `孤儿基线 ${res.orphanWatchesDeleted}${backupNote}`,
            );
          }
        } finally {
          s.close();
        }
      } catch (err) {
        log(`维护失败：${(err as Error).message}`);
      }
    } finally {
      inFlight = false;
    }
  };

  /** Webhook 是外部通道，失败只记录，不重试也不影响站内收件箱。 */
  const deliver = async (period: TrendPeriod, view: TrendingView) => {
    const url = process.env['GA_WEBHOOK_URL'];
    if (!url) return;
    const res = await postWebhook(url, {
      event: 'trending_highlights',
      period,
      at: view.batchAt ?? new Date().toISOString(),
      items: view.highlights.map((h) => ({
        kind: h.kind,
        repo: h.fullName,
        rank: h.rank,
        starsPeriod: h.starsPeriod,
        tagline: h.tagline,
        url: `https://github.com/${h.fullName}`,
      })),
    });
    log(res.ok ? 'Webhook 已投递' : `Webhook 投递失败：${res.error}`);
  };

  const timer = setInterval(() => {
    void runOnce();
  }, tick);
  // 让进程不因为定时器而无法退出
  timer.unref?.();

  // 启动后先跑一次，避免「服务开着但数据是昨天的」
  setTimeout(() => {
    void runOnce();
  }, 3_000).unref?.();

  log(`已启动：日榜每 ${Math.round(dailyEvery / MINUTE)} 分钟、周榜每 ${Math.round(weeklyEvery / MINUTE)} 分钟检查一次`);

  return () => {
    closed = true;
    clearInterval(timer);
  };
}
