import { test } from 'node:test';
import assert from 'node:assert/strict';
import { semanticSearch } from '../src/pipeline/search.ts';
import { MockProvider } from '../src/llm/mock.ts';

const description = 'Desktop video editor with subtitle support';
const repo = { full_name: 'example/cut', description, topics: ['video-editor'], stargazers_count: 73, license: { spdx_id: 'MIT' } };
const need = '想在电脑上剪视频、加字幕，最好能离线用';
const good = { id: 1, reason: '桌面视频编辑器，支持字幕，离线能力未确认。', quote: 'subtitle support' };

test('跨语言检索：限制请求数、按相关性搜公开项目、去重、排除编造的候选和摘录', async (t) => {
  const searches: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const parsed = new URL(url);
    searches.push(parsed);
    if (parsed.searchParams.get('q')?.includes('字幕')) return new Response('', { status: 429 });
    return Response.json({ items: [
      { ...repo, full_name: searches.length === 1 ? 'example/cut' : 'Example/Cut' },
      { full_name: 'another/library', description: 'Codec library', stargazers_count: 31000 },
      { full_name: 'internal/private', private: true },
    ] });
  });
  const calls: string[] = [];
  const llm = new MockProvider(({ user }) => {
    calls.push(user);
    if (calls.length === 1) return { queries: ['is:private', 'a/b', 'VIDEO editor', 'video  editor', 'topic:video-editor', '字幕', 'fourth'] };
    return { picks: [
      { ...good, id: 42 }, { ...good, id: 2 }, { ...good, quote: 'offline mode' },
      { ...good, fullName: 'invented/name' }, good, good,
    ] };
  });
  const result = await semanticSearch(need, { llm });
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[0]!).query, need);
  assert.equal(JSON.parse(calls[1]!).candidates.length, 2);
  assert.doesNotMatch(calls[1]!, /internal\/private/);
  assert.deepEqual(searches.map((u) => u.searchParams.get('q')), ['video editor is:public', 'topic:video-editor is:public', '字幕 is:public']);
  assert.ok(searches.every((u) => !u.searchParams.has('sort')));
  assert.equal(result.source, 'semantic');
  assert.deepEqual(result.items.map((i) => i.fullName), ['example/cut']);
  assert.equal(result.items[0]?.reason, good.reason);
  assert.equal(result.items[0]?.stars, 73);
  assert.equal(result.items[0]?.license, 'MIT');
  assert.match(result.notes.join(), /部分/);
});

test('无模型、改写失败或检索词非法时，只按原词查一次并明确说明', async (t) => {
  const requests = t.mock.method(globalThis, 'fetch', async () => Response.json({ items: [repo] }));
  for (const llm of [null, new MockProvider(() => { throw new Error('timeout'); }), new MockProvider(() => ({ queries: ['org:secret'] }))]) {
    const result = await semanticSearch(need, { llm });
    assert.equal(result.source, 'keyword');
    assert.deepEqual(result.queries, [need]);
    assert.match(result.notes.join(), /按原词/);
    assert.equal(result.items[0]?.reason, undefined);
  }
  assert.equal(requests.mock.callCount(), 3);
});

test('重排失败保留真实候选；明确无匹配则不拿高星仓库凑数', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ items: [repo] }));
  for (const answer of [null, { picks: [{ ...good, id: 9 }] }, { picks: [] }]) {
    const llm = new MockProvider(({ user }) => {
      if (!JSON.parse(user).candidates) return { queries: ['video editor'] };
      if (!answer) throw new Error('timeout');
      return answer;
    });
    const result = await semanticSearch(need, { llm });
    if (answer?.picks.length === 0) {
      assert.equal(result.source, 'semantic');
      assert.equal(result.items.length, 0);
    } else {
      assert.equal(result.source, 'expanded');
      assert.equal(result.items[0]?.fullName, repo.full_name);
      assert.match(result.notes.join(), /未作语义筛选/);
    }
  }
});

test('无候选不调第二次模型；全部查询失败不能伪装成零结果', async (t) => {
  let calls = 0;
  const llm = new MockProvider(() => { calls++; return { queries: ['video editor', '剪视频'] }; });
  let ok = true;
  t.mock.method(globalThis, 'fetch', async () => ok ? Response.json({ items: [] }) : new Response('', { status: 429 }));
  const result = await semanticSearch(need, { llm });
  assert.equal(result.items.length, 0);
  assert.equal(calls, 1);
  ok = false;
  await assert.rejects(semanticSearch(need, { llm }), /配额/);
  assert.equal(calls, 2);
});
