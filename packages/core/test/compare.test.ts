import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildComparison, comparePrompt } from '../src/taste/compare.ts';
import { makeProfile } from './fixtures.ts';

const profile = (name: string, over: Record<string, unknown> = {}) => {
  const p = makeProfile({ fullName: name } as never);
  return {
    ...p,
    subject: { ...p.subject, fullName: name, htmlUrl: `https://github.com/${name}` },
    health: { ...p.health, ...over },
  } as never;
};

const brief = (over: Record<string, unknown> = {}) =>
  ({
    identity: { oneLiner: '一句话定位', kind: 'library', problemsSolved: [], notFor: [] },
    capabilities: [{ name: 'a' }, { name: 'b' }],
    adoption: { entryCost: 'low', docsQuality: 'ok', breakingChangeRisk: 'medium' },
    verdict: { label: 'worth', reason: '理由', bestFor: '适合的人' },
    alternatives: [],
    confidence: 0.8,
    ...over,
  }) as never;

test('对比：客观指标与判断结论分组展示，空缺维度被裁掉', () => {
  const cmp = buildComparison([
    { profile: profile('a/one', { stars: 1000, contributors: 10 }), brief: brief(), analyzedAt: '2026-11-01T00:00:00Z', degraded: false },
    { profile: profile('a/two', { stars: 5000, contributors: null }), brief: brief(), analyzedAt: '2026-11-02T00:00:00Z', degraded: false },
  ]);

  assert.deepEqual(cmp.columns.map((c) => c.fullName), ['a/one', 'a/two']);
  assert.ok(cmp.rows.some((r) => r.group === 'facts' && r.key === 'stars'));
  assert.ok(cmp.rows.some((r) => r.group === 'judgement' && r.key === 'verdict'));

  const stars = cmp.rows.find((r) => r.key === 'stars')!;
  assert.equal(stars.best, 'high');
  assert.deepEqual(stars.values, [1000, 5000]);
  assert.equal(cmp.warnings.length, 0);
});

test('对比：没有解析结论的仓库只参与客观指标，并如实提示', () => {
  const cmp = buildComparison([
    { profile: profile('a/one'), brief: brief(), analyzedAt: '2026-11-01T00:00:00Z', degraded: false },
    { profile: profile('a/two'), brief: null, analyzedAt: null, degraded: false },
  ]);

  const verdict = cmp.rows.find((r) => r.key === 'verdict')!;
  assert.deepEqual(verdict.values, ['值得用', null]);
  assert.ok(cmp.warnings.some((w) => w.includes('a/two')), '必须提示哪个仓库没有结论');
  assert.equal(cmp.columns[1]?.hasAnalysis, false);
});

test('对比：给模型的提示只包含表里的数据，并明确禁止引入外部事实', () => {
  const cmp = buildComparison([
    { profile: profile('a/one'), brief: brief(), analyzedAt: null, degraded: false },
    { profile: profile('a/two'), brief: brief({ verdict: { label: 'skip', reason: '停更', bestFor: null } }), analyzedAt: null, degraded: false },
  ]);

  const prompt = comparePrompt(cmp.columns, cmp.rows);
  assert.match(prompt, /a\/one \| a\/two/);
  assert.match(prompt, /只能使用上面表格里的信息/);
  assert.match(prompt, /不许出现表格里没有的项目名/);
  // 不允许模型另起标题或列表，否则前端渲染会错位
  assert.match(prompt, /不要标题、不要 markdown 列表/);
});


test('对比：同一分组必须连续出现（前端按分组变化插表头）', () => {
  const cmp = buildComparison([
    { profile: profile('a/one'), brief: brief(), analyzedAt: null, degraded: false },
    { profile: profile('a/two'), brief: brief(), analyzedAt: null, degraded: false },
  ]);

  const groups = cmp.rows.map((r) => r.group);
  const switches = groups.filter((g, i) => i > 0 && g !== groups[i - 1]).length;
  assert.equal(switches, 1, `分组只应从判断结论切到客观指标一次，实际切换 ${switches} 次：${groups.join(',')}`);
  assert.equal(groups[0], 'judgement');
  assert.equal(groups.at(-1), 'facts');
});
