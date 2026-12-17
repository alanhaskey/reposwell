import type { DatabaseSync } from 'node:sqlite';

// 白名单同时是报告的字典。禁止拼入搜索词、仓库名、路径、报错文本或设备标识。
export const VIEW_NAMES = ['repo', 'trending', 'topic', 'explore', 'stars', 'bookmarks', 'settings', 'taste', 'radar'];
const labels: Record<string, string> = {
  'view.repo': '进入解析', 'view.trending': '进入趋势', 'view.topic': '进入话题', 'view.explore': '进入探索',
  'view.stars': '进入标星', 'view.bookmarks': '进入收藏', 'view.settings': '进入设置', 'view.taste': '进入懂我', 'view.radar': '进入雷达',
  'semantic.results': '语义搜索有结果', 'semantic.empty': '语义搜索无结果', 'semantic.failed': '语义搜索失败',
  'semantic.fallback': '语义搜索退回关键词', 'semantic.selected': '语义结果有选择', 'semantic.reuse': '重新查看上次搜索',
  'semantic.abandoned': '语义搜索返回前离开', 'semantic.reformulate': '未选项目后换描述搜索',
  'keyword.results': '关键词有结果', 'keyword.empty': '关键词无结果', 'keyword.failed': '关键词失败', 'keyword.selected': '关键词结果有选择',
  'pick.top3': '首次选择前三项', 'pick.other': '首次选择第四项及以后',
  'tab.front': '前台新开', 'tab.background': '后台新开', 'tab.seen': '后台项目首次查看', 'tab.unseen': '后台项目未看就关闭',
  'tab.switch': '切换到已有项目', 'tab.close': '关闭项目', 'tab.pending': '解析完成前关闭',
  'analysis.profile': '基础档案返回', 'analysis.fresh': '新生成判断（总耗时）', 'analysis.cached': '复用判断（总耗时）',
  'analysis.model': '判断生成与校验阶段', 'analysis.noBrief': '只有客观档案', 'analysis.failed': '解析失败',
  'analysis.force': '手动重解析', 'analysis.retry': '解析失败后重试', 'analysis.render': '首次构建完整详情 DOM',
  'repo.shown': '项目详情实际展示', 'repo.github': '前往 GitHub', 'repo.alternative': '查看同类',
  'repo.file': '查看文件', 'repo.toc': '点击章节导读', 'repo.translate': '翻译完成', 'repo.translateFailed': '翻译失败',
  'repo.bookmark': '收藏成功', 'repo.star': '标星成功', 'repo.pdf': '生成 PDF', 'repo.pdfFailed': 'PDF 失败',
  'compare.done': '对比成功', 'compare.failed': '对比失败', 'inbox.pick': '从通知打开',
  'recommend.batch': '推荐返回非空列表', 'recommend.open': '打开推荐', 'recommend.dismiss': '不看推荐',
  'recommend.save': '收藏推荐', 'recommend.refresh': '换一批推荐', 'recommend.failed': '推荐失败',
};

export interface Metric { key: string; ms?: number }
export function validBatch(events: unknown): events is Metric[] {
  return Array.isArray(events) && events.length > 0 && events.length <= 48 && events.every(e =>
    e && typeof e.key === 'string' && Object.hasOwn(labels, e.key) &&
    Object.keys(e).every(k => k === 'key' || k === 'ms') &&
    (e.ms === undefined || (Number.isInteger(e.ms) && e.ms >= 0 && e.ms <= 3_600_000)));
}

// SQLite 存服务所在时区的自然日，不用 UTC 切断晚间跨零点的使用。
function day(ago: number) {
  const d = new Date();
  d.setDate(d.getDate() - ago);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function pruneMetrics(db: DatabaseSync) {
  db.prepare('DELETE FROM metrics_daily WHERE day < ?').run(day(89));
}

export function recordMetrics(db: DatabaseSync, events: Metric[]) {
  if (!validBatch(events)) throw new Error('无效的统计项');
  const today = day(0);
  const stmt = db.prepare(`INSERT INTO metrics_daily(day, event, n, timed, total_ms, slow)
    VALUES (?, ?, 1, ?, ?, ?)
    ON CONFLICT(day,event) DO UPDATE SET n=n+1, timed=timed+excluded.timed,
      total_ms=total_ms+excluded.total_ms, slow=slow+excluded.slow`);
  db.exec('BEGIN IMMEDIATE');
  try {
    pruneMetrics(db);
    const legacy = db.prepare(`INSERT INTO view_stats (view, count, last_at) VALUES (?, 1, ?)
      ON CONFLICT(view) DO UPDATE SET count = view_stats.count + 1, last_at = excluded.last_at`);
    for (const { key, ms } of events) {
      stmt.run(today, key, Number(ms !== undefined), ms ?? 0, Number((ms ?? 0) >= 10000));
      if (key.startsWith('view.')) legacy.run(key.slice(5), new Date().toISOString());
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** 对比相邻且不重叠的自然日窗口；没有采样不能解释为没有使用。只读，供设置页与命令行共用。 */
export function readInsights(db: DatabaseSync, days: 7 | 30 = 7) {
  const start = day(days - 1), previous = day(days * 2 - 1), end = day(0);
  const rows = db.prepare(`SELECT day,event,n,timed,total_ms,slow FROM metrics_daily
    WHERE day BETWEEN ? AND ? ORDER BY day`).all(previous, end) as unknown as
    { day: string; event: string; n: number; timed: number; total_ms: number; slow: number }[];
  function summarize(from: string, until: string) {
    const dates = new Set<string>();
    const metrics: Record<string, { label: string; count: number; samples: number; avgMs: number | null; slow: number }> = {};
    const sums: Record<string, number> = {};
    for (const row of rows) {
      if (row.day < from || row.day > until || !Object.hasOwn(labels, row.event)) continue;
      dates.add(row.day);
      const key = row.event;
      const m = metrics[key] ??= { label: labels[key]!, count: 0, samples: 0, avgMs: null, slow: 0 };
      m.count += row.n;
      m.samples += row.timed;
      m.slow += row.slow;
      sums[key] = (sums[key] ?? 0) + row.total_ms;
      if (m.samples) m.avgMs = Math.round(sums[key] / m.samples);
    }
    return { from, until, activeDays: dates.size, metrics };
  }
  return { current: summarize(start, end), previous: summarize(previous, day(days)) };
}
