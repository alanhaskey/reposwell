import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveHighlights, dayKey } from '../src/rules/highlights.ts';

const row = (over: Partial<{ fullName: string; rank: number; starsPeriod: number | null; change: string; tagline: string | null }> = {}) => ({
  fullName: 'a/one',
  rank: 1,
  starsPeriod: 500,
  change: 'new',
  tagline: '一句话',
  ...over,
});

test('提醒：新进榜无条件入选，涨幅达阈值也入选（需显式开启涨幅）', () => {
  const now = new Date('2026-11-21T04:00:00Z');
  const hits = deriveHighlights(
    [
      row({ fullName: 'a/new', change: 'new', starsPeriod: 10 }),
      row({ fullName: 'b/surge', change: 'up', starsPeriod: 900 }),
      row({ fullName: 'c/quiet', change: 'same', starsPeriod: 20 }),
    ],
    'daily',
    { now, minStarsPeriod: 200, includeSurge: true },
  );
  const names = hits.map((h) => h.fullName);
  assert.ok(names.includes('a/new'), '新进榜即使涨幅小也应入选');
  assert.ok(names.includes('b/surge'), '涨幅超阈值应入选');
  assert.ok(!names.includes('c/quiet'), '既非新进、涨幅也不达阈值的应被过滤');
});

test('提醒：同一仓库只保留分数最高的一条，不重复推送', () => {
  const hits = deriveHighlights(
    [row({ fullName: 'a/one', change: 'new', starsPeriod: 500 }), row({ fullName: 'a/one', change: 'up', starsPeriod: 500 })],
    'daily',
    { now: new Date('2026-11-21T04:00:00Z') },
  );
  assert.equal(hits.length, 1);
  assert.equal(hits[0]?.kind, 'new_entrant', '新进加权更高，应保留新进这条');
});

test('提醒：按条数上限截断，且分数降序', () => {
  const now = new Date('2026-11-21T04:00:00Z');
  const rows = Array.from({ length: 10 }, (_, i) =>
    row({ fullName: `a/r${i}`, starsPeriod: 100 * (i + 1), change: 'new' }),
  );
  const hits = deriveHighlights(rows, 'daily', { now, limit: 3 });
  assert.equal(hits.length, 3);
  assert.ok(hits[0]!.score >= hits[1]!.score && hits[1]!.score >= hits[2]!.score);
});

test('提醒：去重键按天生成，跨天可再次提醒', () => {
  const d1 = new Date('2026-11-21T04:00:00Z');
  const d2 = new Date('2026-11-22T04:00:00Z');
  const a = deriveHighlights([row()], 'daily', { now: d1 })[0]!;
  const b = deriveHighlights([row()], 'daily', { now: d2 })[0]!;

  assert.equal(a.dedupeKey, `daily:a/one:new_entrant:${dayKey(d1)}`);
  assert.notEqual(a.dedupeKey, b.dedupeKey, '不同日期应视为不同提醒，否则一周只会提醒一次');
});

test('提醒：日榜与周榜的去重键互不冲突', () => {
  const now = new Date('2026-11-21T04:00:00Z');
  const daily = deriveHighlights([row()], 'daily', { now })[0]!;
  const weekly = deriveHighlights([row()], 'weekly', { now })[0]!;
  assert.notEqual(daily.dedupeKey, weekly.dedupeKey);
});


test('提醒：涨幅类默认不推送——实测它占了通知总量的三分之二', () => {
  const now = new Date('2026-11-21T04:00:00Z');
  const hits = deriveHighlights(
    [
      row({ fullName: 'a/new', change: 'new', starsPeriod: 10 }),
      row({ fullName: 'b/surge', change: 'up', starsPeriod: 9999 }),
    ],
    'daily',
    { now, minStarsPeriod: 200 },
  );

  const names = hits.map((h) => h.fullName);
  assert.ok(names.includes('a/new'), '新进榜仍然要推');
  assert.ok(!names.includes('b/surge'), '默认不该推涨幅，否则通知会被噪音淹没');
});
