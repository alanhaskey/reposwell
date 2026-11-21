/**
 * 进程内调度器。
 *
 * 用户的原话是「每小时或每天自动去搜集」——如果只在打开页面时才抓，那不叫助手，
 * 叫懒加载。这里让服务常驻时自己攒时间序列，并且日/周榜并行抓。
 *
 * 幂等口径：不是"跑过一次就别跑"，而是「当前批次是否足够新」。
 * 这样进程重启、手动刷新、定时触发三种来源不会互相打架。
 */
import { buildTrendingView, Store, DEFAULT_DB_PATH } from '@ga/core';
import type { LlmProvider, TrendPeriod } from '@ga/core';

export interface SchedulerOptions {
  provider?: LlmProvider | null;
  token?: string | undefined;
  /** 日榜最短刷新间隔，默认 2 小时。 */
  dailyEveryMs?: number;
  /** 周榜最短刷新间隔，默认 6 小时。 */
  weeklyEveryMs?: number;
  /** 轮询间隔，默认 5 分钟。 */
  tickMs?: number;
  log?: (message: string) => void;
}

const MINUTE = 60_000;

export function startScheduler(opts: SchedulerOptions = {}): () => void {
  const dailyEvery = opts.dailyEveryMs ?? 2 * 60 * MINUTE;
  const weeklyEvery = opts.weeklyEveryMs ?? 6 * 60 * MINUTE;
  const tick = opts.tickMs ?? 5 * MINUTE;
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

      if (!daily && !weekly) return;

      // 日榜与周榜互不依赖，并行抓
      const tasks: Promise<void>[] = [];
      for (const [period, need] of [['daily', daily], ['weekly', weekly]] as [TrendPeriod, boolean][]) {
        if (!need) continue;
        tasks.push(
          (async () => {
            const s = new Store(DEFAULT_DB_PATH);
            try {
              const view = await buildTrendingView(s, {
                period,
                refresh: true,
                token: opts.token,
                provider: opts.provider ?? null,
              });
              const fresh = view.items.filter((i) => i.change === 'new').length;
              log(`${period} 已更新：${view.items.length} 条，新进 ${fresh}，掉出 ${view.dropped.length}`);
            } catch (err) {
              log(`${period} 抓取失败：${(err as Error).message}`);
            } finally {
              s.close();
            }
          })(),
        );
      }

      await Promise.allSettled(tasks);
    } finally {
      inFlight = false;
    }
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
