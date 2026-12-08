import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeTaste } from '../src/taste/profile.ts';
import { validatePicks, type Candidate, type RecPick } from '../src/taste/recommend.ts';

function candidate(name: string): Candidate {
  return {
    fullName: name,
    description: null,
    language: 'TypeScript',
    stars: 1000,
    topics: ['ai'],
    score: 10,
    reasons: ['话题 ai'],
  };
}

test('口味：标星与收藏属于强信号，权重高于打开记录', () => {
  const taste = computeTaste({
    starred: [{ fullName: 'a/one', topics: ['ai'], language: 'Python' }],
    bookmarked: ['a/two'],
    analyses: [{ fullName: 'a/one', label: 'worth', kind: 'app' }],
    interactions: [{ fullName: 'a/three', opens: 3, dismisses: 0, analyzed: 0 }],
  });

  assert.equal(taste.topics[0]?.topic, 'ai');
  assert.equal(taste.sample.starred, 1);
  assert.equal(taste.sample.opened, 3);
});

test('口味：喜欢和不喜欢会互相抵消，负向话题单独记入 avoid', () => {
  const taste = computeTaste({
    starred: [{ fullName: 'a/good', topics: ['ai'], language: 'Python' }],
    bookmarked: [],
    // a/bad 没被标星、解析后判为不建议 → 净负分，其话题应进 avoid
    analyses: [{ fullName: 'a/bad', label: 'skip', kind: 'app', topics: ['blockchain'] }],
    interactions: [],
  });

  assert.ok(taste.topics.some((t) => t.topic === 'ai'), '正向话题应保留');
  assert.ok(!taste.topics.some((t) => t.topic === 'blockchain'), '被判不建议的话题不该进正向画像');
  assert.ok(taste.avoid.topics.includes('blockchain'), '应记入回避话题');
});

test('口味：样本不足时如实标注，不装作懂你', () => {
  const empty = computeTaste({ starred: [], bookmarked: [], analyses: [], interactions: [] });
  assert.equal(empty.confidence, 'insufficient');
  assert.equal(empty.topics.length, 0);

  const few = computeTaste({
    starred: [
      { fullName: 'a/1', topics: ['ai'], language: 'Python' },
      { fullName: 'a/2', topics: ['ai'], language: 'Python' },
    ],
    bookmarked: [],
    analyses: [],
    interactions: [],
  });
  assert.equal(few.confidence, 'insufficient', '2 个样本还不足以形成画像');

  const many = computeTaste({
    starred: Array.from({ length: 10 }, (_, i) => ({ fullName: `a/${i}`, topics: ['ai'], language: 'Python' })),
    bookmarked: [],
    analyses: [],
    interactions: [],
  });
  assert.equal(many.confidence, 'ok');
});

test('推荐闸门：模型返回候选集之外的仓库必须被丢弃', () => {
  const allowed = new Set(['a/one', 'a/two']);
  const picks: RecPick[] = [
    { fullName: 'a/one', why: '符合你的 ai 偏好', fit: 'high' },
    { fullName: 'ghost/repo', why: '凭空编出来的', fit: 'high' },
    { fullName: 'a/two', why: '形态契合', fit: 'medium' },
    { fullName: 'a/one', why: '重复条目', fit: 'medium' },
  ];

  const { valid, rejected } = validatePicks(picks, allowed);
  assert.deepEqual(valid.map((p) => p.fullName), ['a/one', 'a/two']);
  assert.deepEqual(rejected, ['ghost/repo']);
});

test('推荐：模型不可用时退回规则排序，并如实说明', async () => {
  const { recommend } = await import('../src/taste/pipeline.ts');
  const { Store } = await import('../src/db/store.ts');

  const store = new Store(':memory:');
  store.upsertStars(
    Array.from({ length: 10 }, (_, i) => ({
      fullName: `star/${i}`,
      starredAt: null,
      description: null,
      language: 'TypeScript',
      stars: null,
      topics: ['ai'],
      archived: false,
      htmlUrl: '',
    })),
  );

  const res = await recommend(store, {
    llm: null,
    candidates: [candidate('new/one'), candidate('new/two')],
  });

  assert.equal(res.source, 'rules');
  assert.equal(res.picks.length, 2);
  assert.ok(res.notes.some((n) => n.includes('未配置模型')), '换排序方式这件事用户需要知道');
  assert.match(res.picks[0]!.why, /匹配你的偏好/);
  store.close();
});

test('推荐：模型给出候选外的仓库时，只保留合法条目', async () => {
  const { recommend } = await import('../src/taste/pipeline.ts');
  const { Store } = await import('../src/db/store.ts');

  const store = new Store(':memory:');
  store.upsertStars(
    Array.from({ length: 10 }, (_, i) => ({
      fullName: `star/${i}`,
      starredAt: null,
      description: null,
      language: 'TypeScript',
      stars: null,
      topics: ['ai'],
      archived: false,
      htmlUrl: '',
    })),
  );

  const llm = {
    id: 'fake',
    async complete() {
      return {
        model: 'fake',
        json: {
          schemaVersion: 'recommend/1',
          picks: [
            { fullName: 'new/one', why: '贴合你长期关注的 ai 方向，值得一试', fit: 'high' },
            { fullName: 'fake/invented', why: '这个仓库并不存在，应该被丢掉', fit: 'high' },
          ],
        },
      };
    },
  };

  const res = await recommend(store, { llm: llm as never, candidates: [candidate('new/one'), candidate('new/two')] });

  assert.equal(res.source, 'llm');
  assert.deepEqual(res.picks.map((p) => p.fullName), ['new/one']);
  assert.ok(res.repairs.some((r) => r.includes('不在候选')), '修复记录里要留下丢弃痕迹（供日志排查）');
  assert.ok(!res.notes.some((n) => n.includes('不在候选')), '但这条不该出现在给用户看的说明里');
  store.close();
});

test('推荐：模型输出不合契约时退回规则排序', async () => {
  const { recommend } = await import('../src/taste/pipeline.ts');
  const { Store } = await import('../src/db/store.ts');

  const store = new Store(':memory:');
  store.upsertStars(
    Array.from({ length: 10 }, (_, i) => ({
      fullName: `star/${i}`,
      starredAt: null,
      description: null,
      language: 'TypeScript',
      stars: null,
      topics: ['ai'],
      archived: false,
      htmlUrl: '',
    })),
  );

  const llm = {
    id: 'fake',
    async complete() {
      return { model: 'fake', json: { schemaVersion: 'recommend/1', picks: [] } };
    },
  };

  const res = await recommend(store, { llm: llm as never, candidates: [candidate('new/one')] });
  assert.equal(res.source, 'rules');
  assert.ok(res.notes.some((n) => n.includes('未能生成个性化解释')), '说明为什么没有解释');
  assert.ok(res.repairs.some((r) => r.includes('不合契约')), '技术细节进 repairs');
  store.close();
});


test('口味：只有跳过信号的仓库会进回避话题（推荐里的「不看」就是这条路）', () => {
  const taste = computeTaste({
    starred: [{ fullName: 'a/good', topics: ['ai'], language: 'Python' }],
    bookmarked: [],
    analyses: [],
    interactions: [
      // 没有任何正向信号，只被跳过两次
      { fullName: 'a/noisy', opens: 0, dismisses: 2, analyzed: 0, topics: ['crypto', 'web3'] },
    ],
  });

  assert.ok(taste.avoid.topics.includes('crypto'), '被跳过的仓库其话题应进回避');
  assert.ok(!taste.topics.some((t) => t.topic === 'crypto'), '负向话题不该出现在正向画像里');
});

test('口味：正负混合时以净分为准，不轻易把喜欢的东西划进回避', () => {
  const taste = computeTaste({
    starred: [{ fullName: 'a/mixed', topics: ['cli'], language: 'Go' }],
    bookmarked: [],
    analyses: [{ fullName: 'a/mixed', label: 'worth', kind: 'cli' }],
    // 同一个仓库被标星、判为值得用，只是偶尔跳过 → 净分为正，不该进回避
    interactions: [{ fullName: 'a/mixed', opens: 0, dismisses: 1, analyzed: 1 }],
  });

  assert.ok(taste.topics.some((t) => t.topic === 'cli'), '仍是正向偏好');
  assert.ok(!taste.avoid.topics.includes('cli'), '混合信号不该被划为回避');
});

test('推荐：理由超长只裁剪该条，不整份作废', async () => {
  const { salvagePicks, truncateReadable } = await import('../src/taste/recommend.ts');
  const allowed = new Set(['a/one', 'a/two']);

  const longWhy = '这个项目非常契合你长期关注的 ai 与 claude-code 话题，而且以插件形态接入，' + '安装后即可使用，几乎没有额外配置成本，适合你这种希望开箱即用的使用者。'.repeat(2);

  const { picks, repairs } = salvagePicks(
    {
      picks: [
        { fullName: 'a/one', why: longWhy, fit: 'high' },
        { fullName: 'a/two', why: '契合你的偏好，值得一看', fit: 'medium' },
      ],
    },
    allowed,
  );

  assert.equal(picks.length, 2, '两条都应保留');
  assert.ok(picks[0]!.why.length <= 90, `超长理由应被裁剪，实际 ${picks[0]!.why.length} 字`);
  assert.ok(repairs.some((r) => r.includes('超长')), '应说明做过裁剪');
  assert.equal(picks[1]!.why, '契合你的偏好，值得一看', '正常条目不该被改动');
});

test('推荐：裁剪切在可读边界，不留半截句子', async () => {
  const { truncateReadable } = await import('../src/taste/recommend.ts');
  const text = '第一句话说明它符合你的口味。第二句话讲形态也合适，第三句话讲维护状况一般，第四句话是多余的补充说明内容需要被砍掉';
  const cut = truncateReadable(text, 30);
  assert.ok(cut.length <= 30);
  assert.ok(/[。！？；，、]$/.test(cut) || cut.length === 30, `应切在标点处或硬截，实际：${cut}`);
});

test('推荐：候选外的条目被丢弃，其余仍然可用（不会整份退回规则）', async () => {
  const { salvagePicks } = await import('../src/taste/recommend.ts');
  const { picks, repairs } = salvagePicks(
    {
      picks: [
        { fullName: 'a/one', why: '符合你的偏好，值得一看', fit: 'high' },
        { fullName: 'fake/invented', why: '这个仓库不存在，应该被丢掉', fit: 'high' },
        { fullName: 'a/two', why: '形态与你常用的一致', fit: 'wat' },
      ],
    },
    new Set(['a/one', 'a/two']),
  );

  assert.deepEqual(picks.map((p) => p.fullName), ['a/one', 'a/two']);
  assert.equal(picks[1]!.fit, 'medium', '非法枚举应被兜底为 medium');
  assert.ok(repairs.some((r) => r.includes('不在候选')), '应说明丢弃了编造仓库');
});

test('推荐：输出正常时不做任何修复', async () => {
  const { salvagePicks } = await import('../src/taste/recommend.ts');
  const { picks, repairs } = salvagePicks(
    { picks: [{ fullName: 'a/one', why: '契合你的偏好，值得一看', fit: 'high' }] },
    new Set(['a/one']),
  );
  assert.equal(picks.length, 1);
  assert.deepEqual(repairs, [], '没有问题时不该留下噪音提示');
});
