/**
 * 领域类型。手工镜像 contracts/*.schema.json 的形态。
 *
 * 为什么不从 schema 生成：契约是 JSON Schema（唯一真源），类型只是它的编译期影子。
 * 二者一致性由 test/contracts.test.ts 兜底——每个 sample 必须同时通过运行时校验与类型检查。
 */

export type ReadmeLang = 'en' | 'zh' | 'other' | 'none';
export type LicenseRisk = 'none' | 'caution' | 'high' | 'unknown';
export type BusFactorRisk = 'low' | 'medium' | 'high' | 'unknown';
export type BriefStatus = 'ok' | 'degraded' | 'insufficient' | 'failed';
export type VerdictLabel = 'worth' | 'watch' | 'skip' | 'insufficient';
export type CitationKind =
  | 'readme'
  | 'readme_zh'
  | 'topics'
  | 'manifest'
  | 'tree'
  | 'releases'
  | 'issues'
  | 'meta';

export interface Subject {
  fullName: string;
  owner?: string;
  name?: string;
  defaultBranch: string;
  headSha: string;
  readmeBlobSha: string | null;
  htmlUrl: string;
  archived: boolean;
  isFork: boolean;
  pushedAt: string | null;
}

export interface Quality {
  readmeBytes: number;
  readmePath?: string | null;
  readmeLang: ReadmeLang;
  hasZhReadme: boolean;
  zhReadmePath?: string | null;
  manifestFiles?: string[];
  topLevelFileCount?: number;
}

export interface Health {
  stars: number;
  forks: number;
  watchers?: number | null;
  openIssues: number;
  contributors?: number | null;
  createdAt?: string | null;
  pushedAt?: string | null;
  commitPerWeek90: number;
  participationAvailable?: boolean;
  starsPerDay30?: number | null;
  releaseCadenceDays?: number | null;
  latestReleaseAt?: string | null;
  busFactorRisk: BusFactorRisk;
  busFactorNote?: string;
}

export interface LicenseInfo {
  spdx: string | null;
  risk: LicenseRisk;
  reason?: string;
  /** 一句话中文许可说明，供界面悬浮提示。 */
  summary?: string | null;
}

export interface ReleaseAsset {
  name: string;
  sizeKb: number | null;
  downloadUrl: string;
}

export interface Release {
  tag: string;
  publishedAt: string;
  /** 可直接点击下载的发布产物。 */
  assets?: ReleaseAsset[];
}

export interface Facts {
  description?: string | null;
  topics?: string[];
  homepage?: string | null;
  language: string | null;
  sizeKb: number;
  releases?: Release[];
}

export interface Profile {
  schemaVersion: 'profile/1';
  subject: Subject;
  fetchedAt: string;
  quality: Quality;
  health: Health;
  license: LicenseInfo;
  facts: Facts;
}

export interface Citation {
  id: number;
  kind: CitationKind;
  ref: string;
  quote: string;
}

export interface Capability {
  name: string;
  detail: string;
  citations: number[];
}

export interface Identity {
  oneLiner: string;
  /** 卡片副标题：仓库自述描述的中文版。无描述时为 null。 */
  about?: string | null;
  /** 项目总结段落：3–6 句讲清「做什么、给谁用、怎么上手、门槛在哪」。 */
  summary?: string;
  kind: 'framework' | 'library' | 'cli' | 'app' | 'template' | 'dataset' | 'spec' | 'plugin' | 'other';
  problemsSolved: string[];
  notFor: string[];
}

export interface BriefContent {
  identity: Identity;
  capabilities: Capability[];
  stack: {
    languages: string[];
    frameworks?: string[];
    runtime?: string[];
    fromManifest?: boolean;
  };
  adoption: {
    entryCost: 'low' | 'medium' | 'high';
    entryWhy?: string;
    docsQuality: 'thin' | 'ok' | 'rich';
    breakingChangeRisk: 'low' | 'medium' | 'high';
  };
  alternatives: { name: string; whenBetter: string; repo?: string | null }[];
  verdict: { label: VerdictLabel; reason: string; bestFor?: string };
  warnings: string[];
  citations: Citation[];
  confidence: number;
}

export interface Provenance {
  status: BriefStatus;
  promptVersion: string;
  model?: string | null;
  generatedAt: string;
  sourcesUsed?: string[];
  cacheHit?: boolean;
  cacheKey?: string | null;
  tokensIn?: number | null;
  tokensOut?: number | null;
  latencyMs?: number | null;
  attempts?: number;
  degradeReason?: string | null;
}

export interface Brief {
  schemaVersion: 'brief/1';
  provenance: Provenance;
  content: BriefContent;
}

export interface ReadmeSectionDigest {
  heading: string;
  ref: string | null;
  digest: string;
  important: boolean;
}

/** README 章节目录。只做导航，不评价文档质量。 */
export interface ReadmeDigest {
  schemaVersion: 'readme/1';
  provenance: Provenance;
  sections: ReadmeSectionDigest[];
}

export interface ReadmeView {
  path: string;
  text: string;
  lang: ReadmeLang;
  /** 相对图片路径的解析基准（raw.githubusercontent.com 上该文件所在目录）。 */
  baseUrl: string;
  images: { src: string; alt: string }[];
  digest: ReadmeDigest | null;
}

/** 管线对外的统一响应形态。brief 为 null 是合法状态（未配置模型 / 模型失败）。 */
export interface RepoView {
  profile: Profile;
  brief: Brief | null;
  readme: ReadmeView | null;
  skipReason: 'no_llm' | null;
  notes: string[];
  /** 该仓库是否已在你账号的标星列表里（来自本地同步结果）。 */
  starred?: boolean;
  /** 是否已在本地收藏（关注）。与 starred 是两件不同的事。 */
  bookmarked?: boolean;
  /** true = 这只是抓到客观信息、模型结果尚未补齐的半成品。 */
  partial?: boolean;
}

/** 喂给模型的证据表条目。citation.ref 必须逐字取自这里的 ref。 */
export interface Evidence {
  ref: string;
  kind: CitationKind;
  text: string;
}
