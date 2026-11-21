import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRss } from '../src/rss.ts';
import type { NotificationRow } from '@ga/core';

function row(over: Partial<NotificationRow> = {}): NotificationRow {
  return {
    id: 1,
    created_at: '2026-11-21T04:00:00Z',
    kind: 'new_entrant',
    period: 'daily',
    full_name: 'a/one',
    rank: 3,
    stars_period: 1622,
    tagline: '一句话定位',
    score: 100,
    read_at: null,
    ...over,
  };
}

const opts = { title: 'ga', link: 'http://127.0.0.1:8787', selfUrl: 'http://127.0.0.1:8787/f.xml', description: 'd' };

test('RSS：结构合法且包含条目字段', () => {
  const xml = buildRss([row()], opts);
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<rss version="2.0"/);
  assert.match(xml, /【新进榜 #3】a\/one/);
  assert.match(xml, /一句话定位/);
  assert.match(xml, /当日新增 1622 star/);
  assert.equal((xml.match(/<item>/g) ?? []).length, 1);
});

test('RSS：XML 特殊字符被转义，不会被注入', () => {
  const xml = buildRss([row({ full_name: 'a/<script>', tagline: 'a & b "q"' })], opts);
  assert.ok(!xml.includes('<script>'), '尖括号必须被转义');
  assert.match(xml, /a\/&lt;script&gt;/);
  assert.match(xml, /a &amp; b &quot;q&quot;/);
});

test('RSS：guid 稳定可去重，空列表也能生成合法文档', () => {
  const a = buildRss([row({ id: 7 })], opts);
  const b = buildRss([row({ id: 7 })], opts);
  assert.match(a, /ga:7/);
  assert.equal((a.match(/ga:7/g) ?? []).length, (b.match(/ga:7/g) ?? []).length, 'guid 应只由 id 决定');

  const empty = buildRss([], opts);
  assert.match(empty, /<channel>/);
  assert.ok(!empty.includes('<item>'));
});
