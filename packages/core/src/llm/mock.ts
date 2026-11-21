/**
 * Mock provider —— 仅用于离线测试与契约回归。
 *
 * 刻意不提供「无 API key 时自动降级成启发式摘要」的能力：那会把规则拼凑的文本
 * 伪装成模型判断，用户无法区分。没有 key 就是没有 brief，只给 profile。
 */
import type { Evidence, Profile } from '../types/domain.ts';
import type { LlmProvider, LlmRequest, LlmResponse } from './provider.ts';

export class MockProvider implements LlmProvider {
  readonly id = 'mock';
  private readonly responder: (req: LlmRequest) => unknown;

  constructor(responder: (req: LlmRequest) => unknown) {
    this.responder = responder;
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    return { json: this.responder(req), model: 'mock' };
  }

  async completeText(req: LlmRequest): Promise<{ text: string; model: string }> {
    return { text: `[mock 译文] ${req.user.slice(0, 40)}`, model: 'mock' };
  }
}

const KIND_BY_KEYWORD: [RegExp, string][] = [
  [/framework|框架/i, 'framework'],
  [/cli|命令行|terminal/i, 'cli'],
  [/template|boilerplate|脚手架|starter/i, 'template'],
  [/plugin|extension|插件/i, 'plugin'],
  [/dataset|数据集/i, 'dataset'],
  [/spec|规范|protocol/i, 'spec'],
  [/app|desktop|编辑器|application/i, 'app'],
  [/library|sdk|库/i, 'library'],
];

/** 生成一份结构合法、引用可靠的假结论。用于打通管线，不代表真实分析质量。 */
export function mockBriefContent(profile: Profile, evidence: readonly Evidence[]): unknown {
  const refs = evidence.slice(0, 3);
  const citations = refs.map((e, i) => ({
    id: i,
    kind: e.kind,
    ref: e.ref,
    quote: e.text.replace(/^#+\s*[^\n]*\n/, '').trim().slice(0, 120),
  }));

  const haystack = [profile.facts.description ?? '', ...(profile.facts.topics ?? [])].join(' ');
  const kind = KIND_BY_KEYWORD.find(([re]) => re.test(haystack))?.[1] ?? 'other';
  const firstTopic = profile.facts.topics?.[0] ?? profile.facts.language ?? '软件工程';

  return {
    identity: {
      oneLiner: `${firstTopic}方向的开源项目，面向需要该能力的开发者`,
      about: profile.facts.description ?? null,
      summary: `${profile.subject.fullName} 是一个 ${firstTopic} 方向的开源项目。`
        + '本段由 mock provider 生成，仅用于打通管线，不代表真实分析。',
      kind,
      problemsSolved: [`提供 ${firstTopic} 相关能力`],
      notFor: ['需要开箱即用完整产品形态的场景'],
    },
    capabilities: citations.slice(0, 2).map((c, i) => ({
      name: `能力 ${i + 1}`,
      detail: c.quote.slice(0, 60),
      citations: [c.id],
    })),
    stack: {
      languages: profile.facts.language ? [profile.facts.language] : [],
      runtime: [],
      fromManifest: false,
    },
    adoption: { entryCost: 'medium', docsQuality: 'ok', breakingChangeRisk: 'medium' },
    alternatives: [],
    verdict: { label: 'watch', reason: 'mock 数据，仅供管线联调' },
    warnings: ['这份结论来自 mock provider，不是真实模型输出'],
    citations,
    confidence: 0.5,
  };
}

const KIND_FROM_REF = (ref: string): string => {
  if (ref.includes('#')) return 'readme';
  if (ref === 'topics') return 'topics';
  if (ref === 'releases') return 'releases';
  if (ref === 'meta') return 'meta';
  return 'manifest';
};

/**
 * 从 prompt 里回读证据表 ref，构造离线 provider。
 * 只在 --mock / 测试里使用：它解析 prompt 属于测试替身的取巧，不构成正式链路。
 */
export function autoMockProvider(profile: Profile): LlmProvider {
  return new MockProvider((req) => {
    const refs = [...req.user.matchAll(/^\[E\d+\]\s+(\S+)$/gm)]
      .map((m) => m[1])
      .filter((r): r is string => Boolean(r));
    const evidence: Evidence[] = refs.map((ref) => ({
      ref,
      kind: KIND_FROM_REF(ref) as Evidence['kind'],
      text: ref,
    }));
    return mockBriefContent(profile, evidence);
  });
}
