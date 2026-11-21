import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitMarkdownChunks, translateMarkdown } from '../src/pipeline/translate.ts';
import type { LlmProvider } from '../src/llm/provider.ts';

function fakeProvider(fn: (user: string) => string): LlmProvider {
  return {
    id: 'fake',
    async complete(req) {
      return { json: fn(req.user), model: 'fake' };
    },
  };
}

test('翻译：围栏代码块整块跳过，不送模型', () => {
  const md = [
    '# Title',
    '',
    'Some English prose.',
    '',
    '```bash',
    'npm install foo  # keep me',
    '```',
    '',
    'More prose.',
  ].join('\n');

  const chunks = splitMarkdownChunks(md);
  const codeChunks = chunks.filter((c) => !c.translate);
  assert.equal(codeChunks.length, 1, '应识别出一个代码块');
  assert.match(codeChunks[0]!.text, /npm install foo/);
  assert.match(codeChunks[0]!.text, /```/);

  const prose = chunks.filter((c) => c.translate).map((c) => c.text).join('\n');
  assert.ok(!prose.includes('npm install foo'), '代码不能出现在待翻译内容里');
});

test('翻译：长文档按上限切块，不产生超大请求', () => {
  const para = 'This is a fairly long English paragraph. '.repeat(20);
  const md = Array.from({ length: 30 }, () => para).join('\n\n');
  const chunks = splitMarkdownChunks(md, 1000);
  assert.ok(chunks.length > 3, `应当切出多块，实际 ${chunks.length}`);
  // 切块只在整段边界上进行，所以单块最多超出上限一个段落（这里是 840 字），不会拦腰截断
  for (const c of chunks) assert.ok(c.text.length <= 2000, `块过大：${c.text.length}`);
  for (const c of chunks) {
    assert.ok(!c.text.startsWith(' '), '块不应从半句话中间开始');
  }
});

test('翻译：拼回后代码块原样保留，散文被替换', async () => {
  const md = ['# Title', '', 'English prose here.', '', '```js', 'const a = 1;', '```'].join('\n');
  const provider = fakeProvider(() => '这里是中文译文。');

  const res = await translateMarkdown(md, provider);

  assert.match(res.text, /这里是中文译文/);
  assert.match(res.text, /const a = 1;/, '代码块必须原样保留');
  assert.match(res.text, /```js/, '围栏也要保留');
});

test('翻译：单块失败时保留英文，不整篇失败', async () => {
  // 必须是两段都超过单块上限，才真的会切成两块（小段落会被合并，那是正确行为）
  const md = `${'A'.repeat(2500)}\n\n${'B'.repeat(2500)}`;
  let call = 0;
  const provider: LlmProvider = {
    id: 'flaky',
    async complete(req) {
      call++;
      if (call === 1) throw new Error('boom');
      return { json: '第二段译文。', model: 'fake' };
    },
  };

  const res = await translateMarkdown(md, provider);
  assert.ok(call >= 2, `应切出至少两块，实际调用 ${call} 次`);
  assert.equal(res.failedChunks, 1);
  assert.match(res.text, /A{100}/, '失败的那块应保留英文原文');
  assert.match(res.text, /第二段译文。/, '其他块应正常翻译');
});
