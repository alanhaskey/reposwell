/**
 * 契约与闸门测试。
 *
 * 这些用例的意义不在于"代码跑通了"，而在于证明防幻觉的断言真的会失败——
 * 一个永远通过的闸门等于没有闸门。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  gate,
  lintOneLiner,
  validateBrief,
  validateBriefContent,
  validateProfile,
} from '../src/validate/contracts.ts';
import { EVIDENCE, makeContent, makeProfile } from './fixtures.ts';

const ctx = {
  allowedRefs: new Set(EVIDENCE.map((e) => e.ref)),
  evidenceText: new Map(EVIDENCE.map((e) => [e.ref, e.text])),
  readmeBytes: 9000,
  fromManifest: true,
};

test('契约：profile 与 brief 的合法样例能通过校验', () => {
  assert.deepEqual(validateProfile(makeProfile()), []);

  const content = makeContent();
  assert.deepEqual(validateBriefContent(content), []);

  const brief = {
    schemaVersion: 'brief/1',
    provenance: { status: 'ok', promptVersion: 'p1', generatedAt: '2026-11-21T00:00:00Z' },
    content,
  };
  assert.deepEqual(validateBrief(brief), []);
});

test('契约：模型越界写入 health 会被拒（数字幻觉在结构上不可能）', () => {
  const content = { ...makeContent(), health: { stars: 999999 } };
  assert.notDeepEqual(validateBriefContent(content), []);
});

test('契约：sourcesUsed 不接受未知来源', () => {
  const brief = {
    schemaVersion: 'brief/1',
    provenance: { status: 'ok', promptVersion: 'p1', generatedAt: '2026-11-21T00:00:00Z', sourcesUsed: ['made-up'] },
    content: makeContent(),
  };
  assert.notDeepEqual(validateBrief(brief), []);
});

test('闸门：悬空的 citation id 会被摘掉，能力项随之移除', () => {
  const content = makeContent({
    capabilities: [
      { name: '有证据', detail: 'a', citations: [0] },
      { name: '悬空引用', detail: 'b', citations: [99] },
    ],
  });
  const result = gate(content, ctx);
  assert.equal(result.content.capabilities.length, 1);
  assert.equal(result.content.capabilities[0]?.name, '有证据');
  assert.equal(result.status, 'degraded');
  assert.ok(result.issues.some((i) => i.includes('悬空引用')));
});

test('闸门：自造出处的 citation 会被清除（ref 不在证据表内）', () => {
  const content = makeContent({
    citations: [{ id: 0, kind: 'readme', ref: 'README.md#L999-L1000', quote: '编的' }],
    capabilities: [{ name: 'x', detail: 'y', citations: [0] }],
  });
  const result = gate(content, ctx);
  assert.equal(result.fatal, true, '唯一一条证据被判定为伪造后，结论应不可信');
  assert.ok(result.issues.some((i) => i.includes('疑似自造')));
});

test('闸门：README 过薄时置信度被钳到 0.5', () => {
  const result = gate(makeContent({ confidence: 0.95 }), { ...ctx, readmeBytes: 300 });
  assert.ok(result.content.confidence <= 0.5);
  assert.ok(result.issues.some((i) => i.includes('钳制')));
});

test('闸门：insufficient 状态禁止 worth/skip 强判断', () => {
  const result = gate(
    makeContent({ verdict: { label: 'insufficient', reason: '证据不足' }, confidence: 0.9 }),
    ctx,
  );
  assert.equal(result.status, 'insufficient');
  assert.ok(result.content.confidence <= 0.4, 'insufficient 时必须压低置信度');
});

test('闸门：无 manifest 佐证时置信度打折', () => {
  const result = gate(makeContent({ confidence: 1 }), { ...ctx, fromManifest: false });
  assert.ok(result.content.confidence <= 0.85);
});

test('闸门：重复 citation id 被重编号，引用仍然可解析', () => {
  const content = makeContent({
    citations: [
      { id: 0, kind: 'readme', ref: 'README.md#L1-L12', quote: 'a' },
      { id: 0, kind: 'readme', ref: 'README.md#L30-L38', quote: 'b' },
    ],
    capabilities: [{ name: 'x', detail: 'y', citations: [0] }],
  });
  const result = gate(content, ctx);
  const ids = result.content.citations.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(result.issues.some((i) => i.includes('重复 id')));
});

test('lint：空话句式能被识别，具体描述不被误杀', () => {
  assert.ok(lintOneLiner('一个强大的前端框架').length > 0);
  assert.ok(lintOneLiner('致力于让开发更高效').length > 0);
  assert.deepEqual(lintOneLiner('面向边缘运行时的极简 Web 框架，一套代码跑遍多运行时'), []);
  assert.ok(lintOneLiner('工具').length > 0, '只写「工具」两个字属于零信息');
});

test('闸门：citation 摘录与出处不符会被判为编造原文', () => {
  const content = makeContent({
    citations: [
      { id: 0, kind: 'readme', ref: 'README.md#L1-L12', quote: '本项目内置了完整的服务端渲染与鉴权体系' },
    ],
    capabilities: [{ name: 'x', detail: 'y', citations: [0] }],
  });
  const result = gate(content, ctx);
  assert.ok(
    result.issues.some((i) => i.includes('摘录与出处不符')),
    'quote 在证据里找不到，必须报出来',
  );
});

test('闸门：能力项不得只靠 topics 标签支撑', () => {
  const content = makeContent({
    citations: [
      { id: 0, kind: 'readme', ref: 'README.md#L1-L12', quote: 'widget 是一个组件工具箱。' },
      { id: 1, kind: 'topics', ref: 'topics', quote: 'widgets, typescript' },
    ],
    capabilities: [
      { name: '有实质证据', detail: 'a', citations: [0] },
      { name: '仅标签支撑', detail: 'b', citations: [1] },
    ],
  });
  const result = gate(content, ctx);
  assert.deepEqual(
    result.content.capabilities.map((c) => c.name),
    ['有实质证据'],
    'topics 无法证明能力断言，应移除该能力项',
  );
  assert.ok(result.issues.some((i) => i.includes('标签类证据')));
});
