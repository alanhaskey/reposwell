/** 迭代前只读统计；不要求启动 Web，不创建/迁移业务库，不访问外部服务。 */
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_DB_PATH } from '../packages/core/src/config.ts';
import { readInsights } from '../packages/core/src/db/insights.ts';

function report() {
  if (!existsSync(DEFAULT_DB_PATH)) return console.log('未找到本地库，暂无样本。');
  const db = new DatabaseSync(DEFAULT_DB_PATH, { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='metrics_daily'").get()) {
      return console.log('尚未建立使用统计，请先启动新版服务。');
    }
    const { current, previous } = readInsights(db, process.argv.includes('30') ? 30 : 7);
    const paused = db.prepare("SELECT 1 FROM settings WHERE key='metrics_disabled' AND value='1'").get();
    if (paused) console.log('本机统计已暂停。');
    console.log(`本期 ${current.from} 至 ${current.until}（有记录 ${current.activeDays} 天）· 上期 ${previous.from} 至 ${previous.until}（有记录 ${previous.activeDays} 天）`);
    const keys = new Set([...Object.keys(current.metrics), ...Object.keys(previous.metrics)]);
    if (!keys.size) return console.log('暂无样本。');
    console.log('事件 | 本期 | 上期（次数 / 平均毫秒 / ≥10秒次数；— 表示未观测到）');
    for (const key of [...keys].sort()) {
      const now = current.metrics[key], before = previous.metrics[key];
      const format = (m: typeof now) => !m ? '—' : !m.samples ? `${m.count}` : `${m.count} / ${m.avgMs} ms / ${m.slow}`;
      console.log(`${(now ?? before)!.label} | ${format(now)} | ${format(before)}`);
    }
  } finally { db.close(); }
}
report();
