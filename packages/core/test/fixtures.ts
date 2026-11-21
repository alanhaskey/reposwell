import type { BriefContent, Evidence, Profile } from '../src/types/domain.ts';

export function makeProfile(overrides: Partial<Profile> = {}): Profile {
  const base: Profile = {
    schemaVersion: 'profile/1',
    subject: {
      fullName: 'acme/widget',
      owner: 'acme',
      name: 'widget',
      defaultBranch: 'main',
      headSha: 'a'.repeat(40),
      readmeBlobSha: 'b'.repeat(40),
      htmlUrl: 'https://github.com/acme/widget',
      archived: false,
      isFork: false,
      pushedAt: '2026-11-01T00:00:00Z',
    },
    fetchedAt: '2026-11-21T00:00:00Z',
    quality: {
      readmeBytes: 9000,
      readmePath: 'README.md',
      readmeLang: 'en',
      hasZhReadme: false,
      zhReadmePath: null,
      manifestFiles: ['package.json'],
      topLevelFileCount: 12,
    },
    health: {
      stars: 1200,
      forks: 80,
      openIssues: 12,
      contributors: 24,
      createdAt: '2024-01-01T00:00:00Z',
      pushedAt: '2026-11-01T00:00:00Z',
      commitPerWeek90: 8.5,
      participationAvailable: true,
      starsPerDay30: 1.4,
      releaseCadenceDays: 21,
      latestReleaseAt: '2026-10-20T00:00:00Z',
      busFactorRisk: 'low',
      busFactorNote: '24 位贡献者，维护面较分散。',
    },
    license: { spdx: 'MIT', risk: 'none', reason: 'MIT 宽松许可证。' },
    facts: {
      description: 'A tiny widget toolkit',
      topics: ['widgets', 'typescript'],
      homepage: null,
      language: 'TypeScript',
      sizeKb: 512,
      releases: [{ tag: 'v1.2.0', publishedAt: '2026-10-20T00:00:00Z' }],
    },
  };
  return { ...base, ...overrides };
}

export const EVIDENCE: Evidence[] = [
  { ref: 'README.md#L1-L12', kind: 'readme', text: '## 简介\nwidget 是一个组件工具箱。' },
  { ref: 'README.md#L30-L38', kind: 'readme', text: '## Limitations\n不支持 IE11。' },
  { ref: 'package.json', kind: 'manifest', text: 'name: widget' },
  { ref: 'topics', kind: 'topics', text: 'widgets, typescript' },
];

export function makeContent(overrides: Partial<BriefContent> = {}): BriefContent {
  const base: BriefContent = {
    identity: {
      oneLiner: '面向前端的组件工具箱，一套 API 覆盖表单与布局',
      about: '一个轻量组件库里的小型工具箱',
      kind: 'library',
      problemsSolved: ['避免重复实现表单控件'],
      notFor: ['需要服务端渲染完整框架的场景'],
    },
    capabilities: [
      { name: '组件集合', detail: '提供表单与布局组件', citations: [0] },
      { name: '无运行时依赖', detail: '打包体积小', citations: [2] },
    ],
    stack: { languages: ['TypeScript'], fromManifest: true },
    adoption: { entryCost: 'low', docsQuality: 'ok', breakingChangeRisk: 'medium' },
    alternatives: [{ name: 'Ant Design', whenBetter: '需要企业级完整组件库时。' }],
    verdict: { label: 'worth', reason: '体积小且维护活跃', bestFor: '中小型前端项目' },
    warnings: [],
    citations: [
      { id: 0, kind: 'readme', ref: 'README.md#L1-L12', quote: 'widget 是一个组件工具箱。' },
      { id: 2, kind: 'manifest', ref: 'package.json', quote: 'name: widget' },
    ],
    confidence: 0.8,
  };
  return { ...base, ...overrides };
}
