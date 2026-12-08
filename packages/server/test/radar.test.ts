import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRadarMarkdown } from '../src/index.ts';
import type { AnalysisRow } from '@ga/core';

function row(over: Partial<AnalysisRow> = {}): AnalysisRow {
  return {
    fullName: 'a/one',
    oneLiner: '一句话定位',
    summary: '一段项目介绍',
    kind: 'library',
    label: 'worth',
    reason: '理由',
    analyzedAt: '2026-11-21T04:00:00Z',
    promptVersion: 'brief-v1.3.0',
    confidence: 0.8,
    tokens: 1200,
    ...over,
  };
}

test('雷达导出：按结论分组，且每个项目带着判断理由', () => {
  const md = buildRadarMarkdown([
    row({ fullName: 'a/worth', label: 'worth' }),
    row({ fullName: 'b/watch', label: 'watch' }),
    row({ fullName: 'c/skip', label: 'skip' }),
  ]);

  assert.match(md, /^# 我的技术雷达/m);
  assert.match(md, /共 3 个项目/);
  // 三组都要出现，且顺序稳定（值得用 → 观望 → 不建议）
  const order = ['## 值得用（1）', '## 观望（1）', '## 不建议（1）'].map((s) => md.indexOf(s));
  assert.ok(order.every((i) => i >= 0), '应包含三个分组');
  assert.deepEqual([...order].sort((a, b) => a - b), order, '分组顺序应稳定');

  for (const name of ['a/worth', 'b/watch', 'c/skip']) {
    assert.ok(md.includes(`### ${name}`), `应包含 ${name}`);
  }
  assert.match(md, /- 理由：理由/, '判断理由要带出去，否则导出只是一堆标题');
});

test('雷达导出：空分组不输出标题，全部为空时仍有可用的文档头', () => {
  const only = buildRadarMarkdown([row({ label: 'watch' })]);
  assert.ok(!only.includes('## 值得用'), '没有的项目组不该出现空标题');

  const empty = buildRadarMarkdown([]);
  assert.match(empty, /共 0 个项目/, '空雷达也要能导出，不能崩');
});
