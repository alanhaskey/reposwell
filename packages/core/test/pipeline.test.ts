/**
 * 管线集成测试（无网络、无真实模型）。
 *
 * 专门验证「模型很自信但证据很薄」这条最危险的路径：如果钳制不在管线里生效，
 * 用户拿到的就是一份语气笃定、依据为零的介绍。
 */
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { run } from '../src/pipeline/run.ts';
import assert from 'node:assert/strict';
import { analyze } from '../src/pipeline/analyze.ts';
import { MockProvider } from '../src/llm/mock.ts';
import type { GhClient } from '../src/github/client.ts';
import { makeProfile } from './fixtures.ts';

const STUB_README = '# widget\n\n## Install\n\nnpm i widget\n';
const noopClient = {} as unknown as GhClient;

/**
 * 从提示词的证据表里挑出「正文确实包含该片段」的那条 ref。
 * 不能随手取第一条——摘录与出处必须真的对应，否则闸门会（正确地）判为编造。
 */
function refContaining(promptText: string, needle: string): string {
  const blocks = [...promptText.matchAll(/^\[E\d+\]\s+(\S+)\n```text\n([\s\S]*?)\n```/gm)];
  const hit = blocks.find((b) => (b[2] ?? '').includes(needle));
  assert.ok(hit?.[1], `证据表里没有包含「${needle}」的段落，提示词可能装配错了`);
  return hit![1];
}

/** 一份「语气很笃定」但完全建立在薄证据上的模型输出。 */
function confidentStub(ref: string): unknown {
  return {
    identity: {
      oneLiner: '面向前端的组件工具箱，覆盖表单与布局控件',
      about: '轻量组件库',
      summary: '一个轻量的组件工具箱，提供表单与布局控件，安装后按需引入即可使用，不依赖运行时框架。',
      kind: 'library',
      problemsSolved: ['避免重复实现表单控件'],
      notFor: ['需要服务端渲染完整框架的场景'],
    },
    capabilities: [{ name: '安装', detail: '可通过 npm 安装', citations: [0] }],
    stack: { languages: ['TypeScript'], fromManifest: false },
    adoption: { entryCost: 'low', docsQuality: 'thin', breakingChangeRisk: 'medium' },
    alternatives: [],
    verdict: { label: 'worth', reason: '证据看起来很充分' },
    warnings: [],
    citations: [{ id: 0, kind: 'readme', ref, quote: 'npm i widget' }],
    confidence: 0.95,
  };
}

test('管线：README 极薄时，模型的自信被钳制，且不为系统裁决重试', async () => {
  const profile = makeProfile();
  profile.quality.readmeBytes = 120;

  const provider = new MockProvider((req) => confidentStub(refContaining(req.user, 'npm i widget')));

  const outcome = await analyze(
    profile,
    { path: 'README.md', text: STUB_README },
    { provider, client: noopClient, target: { owner: 'acme', name: 'widget' }, manifestCandidates: [] },
  );

  assert.ok(outcome.brief, `应仍产出可用部分，issues: ${outcome.issues.join('; ')}`);
  assert.ok(
    outcome.brief!.content.confidence <= 0.5,
    `置信度必须被钳制，实际 ${outcome.brief!.content.confidence}`,
  );
  assert.equal(outcome.brief!.provenance.status, 'degraded');
  assert.equal(
    outcome.brief!.provenance.attempts,
    1,
    '钳制是系统裁决、模型改不了，重试只会白烧 token',
  );
});

test('管线：模型反复给出悬空引用时，重试到上限后丢弃结论', async () => {
  const profile = makeProfile();
  const provider = new MockProvider(() => ({
    ...(confidentStub('README.md#L1-L9') as object),
    citations: [{ id: 0, kind: 'readme', ref: 'README.md#L999-L1000', quote: 'npm i widget' }],
    capabilities: [{ name: '安装', detail: '可通过 npm 安装', citations: [0] }],
  }));

  const outcome = await analyze(
    profile,
    { path: 'README.md', text: '# widget\n\n## Install\n\nnpm i widget\n' },
    { provider, client: noopClient, target: { owner: 'acme', name: 'widget' }, manifestCandidates: [] },
  );

  assert.equal(outcome.brief, null, '自造出处无法修复时应放弃 brief，而不是硬塞一份');
});

test('管线：完全没有 README 时不产出 brief，也不编造结论', async () => {
  const outcome = await analyze(
    makeProfile(),
    null,
    {
      provider: new MockProvider(() => ({})),
      client: noopClient,
      target: { owner: 'acme', name: 'widget' },
      manifestCandidates: [],
    },
  );

  assert.equal(outcome.brief, null);
  assert.ok(outcome.issues.some((i) => i.includes('没有 README')));
});

test('强制解析绕过抓取、判断、导读三层缓存，普通访问复用更新后的结果', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ga-refresh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let fetches = 0, briefs = 0, digests = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/widget')) return Response.json({
      full_name: 'acme/widget', name: 'widget', owner: { login: 'acme' }, default_branch: 'main',
      stargazers_count: ++fetches, forks_count: 0, open_issues_count: 0, archived: false, fork: false,
      html_url: 'https://github.com/acme/widget', pushed_at: null, created_at: null,
    });
    if (path.endsWith('/readme')) return Response.json({
      path: 'README.md', sha: 'b'.repeat(40), content: Buffer.from(STUB_README).toString('base64'), encoding: 'base64',
    });
    if (path.endsWith('/commits/main')) return Response.json({ sha: 'a'.repeat(40) });
    return Response.json([]);
  });
  const llm = new MockProvider(({ system, user }) => {
    if (system.includes('章节目录')) {
      digests++;
      return { schemaVersion: 'readme/1', sections: [{ heading: 'Install', digest: '如何安装这个工具', important: true }] };
    }
    briefs++;
    return confidentStub(refContaining(user, 'npm i widget'));
  });
  const analyzeRepo = (opts = {}) => run('acme/widget', { dbPath: join(dir, 'db'), llm, ...opts });
  for (const [i, opts] of [{}, { force: true }, { noCache: true }].entries()) {
    const fresh = await analyzeRepo(opts);
    assert.ok(fresh.brief && fresh.readme?.digest, fresh.notes.join(';'));
    assert.ok(!fresh.brief.provenance.cacheHit);
    const hit = await analyzeRepo();
    assert.ok(hit.brief?.provenance.cacheHit && hit.readme?.digest);
    assert.equal(hit.profile.health.stars, i + 1);
    assert.deepEqual([fetches, briefs, digests], [i + 1, i + 1, i + 1]);
  }
});
