/**
 * 契约校验：唯一真源是 contracts/*.schema.json，本文件只做三件 JSON Schema 做不到的事。
 *
 *   1. 引用完整性 —— citation id 不悬空、ref 必须来自输入证据表（防自造出处）
 *   2. 置信度钳制 —— 证据不足时必须压低 confidence，不允许模型自觉
 *   3. 空话 lint    —— oneLiner 长度合法但零信息的，单独判废
 *
 * 校验器不复制 schema，避免第二份真源漂移。
 */
import { Ajv2020 } from 'ajv/dist/2020.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BriefContent, BriefStatus } from '../types/domain.ts';
import { CONTRACTS_DIR } from '../config.ts';
import { lintChinese } from '../rules/chinese.ts';

const SCHEMA_FILES = [
  'profile.v1.schema.json',
  'brief.llm.v1.schema.json',
  'brief.v1.schema.json',
  'readme.v1.schema.json',
  'taste.v1.schema.json',
  'recommend.v1.schema.json',
  'search.llm.v1.schema.json',
] as const;

function buildAjv() {
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  // 自己注册用到的两个 format。不引 ajv-formats：它的 CJS 默认导出在 NodeNext 下类型不可调用，
  // 而为两个 format 装一个依赖、再写一段 interop 补丁，不如这十行直白。
  ajv.addFormat('date-time', {
    type: 'string',
    validate: (s: string) => s.includes('T') && !Number.isNaN(Date.parse(s)),
  });
  ajv.addFormat('uri', {
    type: 'string',
    validate: (s: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(s),
  });
  for (const file of SCHEMA_FILES) {
    ajv.addSchema(JSON.parse(readFileSync(join(CONTRACTS_DIR, file), 'utf8')), file);
  }
  return ajv;
}

const ajv = buildAjv();

const profileValidator = ajv.getSchema('https://github-assistant.local/contracts/profile.v1.schema.json')!;
const contentValidator = ajv.getSchema('https://github-assistant.local/contracts/brief.llm.v1.schema.json')!;
const briefValidator = ajv.getSchema('https://github-assistant.local/contracts/brief.v1.schema.json')!;
const readmeValidator = ajv.getSchema('https://github-assistant.local/contracts/readme.v1.schema.json')!;
const tasteValidator = ajv.getSchema('https://github-assistant.local/contracts/taste.v1.schema.json')!;
const recommendValidator = ajv.getSchema('https://github-assistant.local/contracts/recommend.v1.schema.json')!;

const searchSchema = 'https://github-assistant.local/contracts/search.llm.v1.schema.json#/$defs/';
export const isSearchQuery = ajv.getSchema<string>(searchSchema + 'query')!;
const searchPickValidator = ajv.getSchema(searchSchema + 'pick')!;
export function isSearchPick(value: unknown): value is { id: number; reason: string; quote: string } {
  return searchPickValidator(value) === true;
}

export class ContractError extends Error {
  readonly issues: string[];
  constructor(message: string, issues: string[]) {
    super(message);
    this.name = 'ContractError';
    this.issues = issues;
  }
}

function formatErrors(errors: readonly { instancePath: string; message?: string }[] | null | undefined): string[] {
  return (errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? 'invalid'}`);
}

export function validateProfile(value: unknown): string[] {
  return profileValidator(value) ? [] : formatErrors(profileValidator.errors);
}

export function validateBriefContent(value: unknown): string[] {
  return contentValidator(value) ? [] : formatErrors(contentValidator.errors);
}

export function validateBrief(value: unknown): string[] {
  return briefValidator(value) ? [] : formatErrors(briefValidator.errors);
}

export function validateReadmeDigest(value: unknown): string[] {
  return readmeValidator(value) ? [] : formatErrors(readmeValidator.errors);
}

export function validateTaste(value: unknown): string[] {
  return tasteValidator(value) ? [] : formatErrors(tasteValidator.errors);
}

export function validateRecommend(value: unknown): string[] {
  return recommendValidator(value) ? [] : formatErrors(recommendValidator.errors);
}

// ---------------------------------------------------------------------------
// 空话 lint：JSON Schema 只能管长度，管不了「长度合法但零信息」
// ---------------------------------------------------------------------------

const EMPTY_PHRASES = [
  '强大的',
  '优秀的',
  '一款',
  '一个强大',
  '高效的',
  '便捷的',
  '一站式',
  '全新的',
  '业界领先',
  '致力于',
  '旨在',
  '让开发更',
];

/** 返回命中的空话；空数组表示通过。 */
export function lintOneLiner(text: string): string[] {
  const hits = EMPTY_PHRASES.filter((p) => text.includes(p));
  // 「一个 XXX 项目」这类句式的另一道检查：整句没有任何具体名词时也难以判定，
  // 这里只拦显式禁词，递归语义判断交给引用闸门（无证据就无法通过）。
  if (/^[^，。]{0,4}(项目|工具)$/.test(text.trim())) hits.push('缺少「是什么 + 给谁用」');
  return hits;
}

// ---------------------------------------------------------------------------
// 闸门：引用完整性 + 置信度钳制 + 状态判定
// ---------------------------------------------------------------------------

export interface GateContext {
  /** 输入证据表允许出现的 ref 全集。citation.ref 不在其中即视为自造出处。 */
  allowedRefs: ReadonlySet<string>;
  /** ref → 证据原文，用于核对 quote 是否真的摘录自该处。 */
  evidenceText: ReadonlyMap<string, string>;
  readmeBytes: number;
  fromManifest: boolean;
}

/**
 * 能力项只能由「有描述力」的证据支撑。
 * topics 是一串标签、meta 是一句仓库描述——它们无法证明「路线快」「类型推导好」这类断言。
 * 仅校验 ref 是否合法挡不住这种引用，因为 topics 本身是合法 ref。
 */
const CAPABILITY_EVIDENCE_KINDS = new Set(['readme', 'readme_zh', 'manifest', 'tree', 'releases', 'issues']);

/** 抹掉空白与 markdown 装饰后比较，容忍模型对换行/反引号的轻微改动。 */
function normalizeForQuote(s: string): string {
  return s.replace(/[\s`*_>#-]+/g, '').toLowerCase();
}

export interface GateResult {
  content: BriefContent;
  status: BriefStatus;
  /** 校验过程中发现、已修复或不致命的问题，会写进 warnings 便于事后排查。 */
  issues: string[];
  /**
   * 其中「模型自己能改对」的那部分。只有这些才值得重跑模型。
   * 置信度钳制是系统裁决，模型无从修改——为它重试三次等于白烧两轮 token。
   */
  repairable: string[];
  /** true = 结论不可信，调用方应丢弃 brief 只保留 profile。 */
  fatal: boolean;
}

/**
 * prompt 或闸门逻辑有实质改动时**必须** bump，否则旧结论会被当作有效缓存复用。
 * v1.1.0：新增 quote 一致性、能力项证据种类限制；prompt 增加 3b/3c 规则。
 * v1.1.1：状态判定移到置信度钳制之后；重试只针对模型可修的问题。
 * v1.2.0：新增 identity.about；全中文规则 + 中英混杂 lint；verdict 三档口径写入 prompt。
 * v1.3.0：新增 identity.summary（项目总结段落）；readme 契约去掉质量评判。
 */
export const PROMPT_VERSION = 'brief-v1.3.0';

/** 每轮校验的问题汇总，供 repair 循环拼进下一轮提示。 */
export function gate(content: BriefContent, ctx: GateContext): GateResult {
  const issues: string[] = [];
  const repairable: string[] = [];
  const note = (msg: string) => {
    issues.push(msg);
    repairable.push(msg);
  };
  let fatal = false;

  // -- 1. citation id 唯一性：重复 id 会让引用指向歧义，直接重编号 --
  const seen = new Set<number>();
  let duplicates = 0;
  for (const c of content.citations) {
    if (seen.has(c.id)) duplicates++;
    seen.add(c.id);
  }
  if (duplicates > 0) {
    content.citations = content.citations.map((c, i) => ({ ...c, id: i }));
    note(`citations 存在 ${duplicates} 个重复 id，已重编号`);
  }
  const validIds = new Set(content.citations.map((c) => c.id));

  // -- 2. 能力项引用完整性 --
  const keptCapabilities = [];
  for (const cap of content.capabilities) {
    const resolved = cap.citations.filter((id) => validIds.has(id));
    if (resolved.length !== cap.citations.length) {
      note(`能力「${cap.name}」引用了不存在的 citation id`);
    }
    if (resolved.length === 0) {
      note(`能力「${cap.name}」无可解析引用，已移除（不保留无证据的能力）`);
      continue;
    }
    keptCapabilities.push({ ...cap, citations: resolved });
  }
  content.capabilities = keptCapabilities;

  // -- 3. quote 必须真的摘录自被引用的证据 --
  for (const citation of content.citations) {
    const source = ctx.evidenceText.get(citation.ref);
    if (source === undefined) continue; // ref 本体是否合法由下一步判定
    const q = normalizeForQuote(citation.quote);
    if (q.length < 10) continue; // 太短无从核对，交给引用完整性
    if (!normalizeForQuote(source).includes(q)) {
      note(`citation 摘录与出处不符（疑似编造原文）：${citation.ref}`);
    }
  }

  // -- 4. 出处必须来自证据表 --
  const forged = content.citations.filter((c) => !ctx.allowedRefs.has(c.ref));
  if (forged.length > 0) {
    for (const f of forged) note(`citation ref 不在证据表内（疑似自造）：${f.ref}`);
    const forgedRefs = new Set(forged.map((c) => c.ref));
    content.citations = content.citations.filter((c) => !forgedRefs.has(c.ref));
    const remaining = new Set(content.citations.map((c) => c.id));
    content.capabilities = content.capabilities
      .map((cap) => ({ ...cap, citations: cap.citations.filter((id) => remaining.has(id)) }))
      .filter((cap) => cap.citations.length > 0);
    const remap = new Map(content.citations.map((c, i) => [c.id, i]));
    content.citations = content.citations.map((c, i) => ({ ...c, id: i }));
    content.capabilities = content.capabilities.map((cap) => ({
      ...cap,
      citations: cap.citations.map((id) => remap.get(id)!).filter((v) => v !== undefined),
    }));
  }

  // -- 5. 能力项不得由 topics / meta 这类无描述力的证据支撑 --
  const kindById = new Map(content.citations.map((c) => [c.id, c.kind]));
  content.capabilities = content.capabilities
    .map((cap) => {
      const usable = cap.citations.filter((id) => {
        const kind = kindById.get(id);
        return kind !== undefined && CAPABILITY_EVIDENCE_KINDS.has(kind);
      });
      if (usable.length !== cap.citations.length) {
        note(`能力「${cap.name}」仅有标签类证据（topics/描述）支撑，已移除`);
      }
      return { ...cap, citations: usable };
    })
    .filter((cap) => cap.citations.length > 0);

  if (content.capabilities.length === 0) {
    note('所有能力项均缺少可解析证据，判断不可信');
    fatal = true;
  }

  // -- 4. 空话 lint --
  const emptyHits = lintOneLiner(content.identity.oneLiner);
  if (emptyHits.length > 0) {
    note(`一句话定位含空泛措辞：${emptyHits.join('、')}`);
  }

  // -- 6. 置信度钳制（模型无权自觉）--
  let cap = 1;
  if (ctx.readmeBytes < 1500) cap = Math.min(cap, 0.5);
  if (ctx.allowedRefs.size < 3) cap = Math.min(cap, 0.5);
  if (content.verdict.label === 'insufficient') cap = Math.min(cap, 0.4);
  if (ctx.fromManifest === false) cap = Math.min(cap, 0.85);
  const clamped = Math.min(content.confidence, cap);
  if (clamped < content.confidence) {
    issues.push(`置信度由 ${content.confidence.toFixed(2)} 钳制为 ${clamped.toFixed(2)}（证据强度不足）`);
    content.confidence = clamped;
  }

  // -- 7. 状态判定必须放在钳制之后 --
  // 早期版本把判定写在钳制之前，结果「置信度被压低」却仍然报 ok，
  // 降级矩阵就此漏报——这类顺序错误不会报错，只会让状态说谎。
  let status: BriefStatus = 'ok';
  if (content.verdict.label === 'insufficient') status = 'insufficient';
  else if (issues.length > 0) status = 'degraded';

  // insufficient 时禁止强判断（schema 也有这道，这里保证语义一致）
  if (status === 'insufficient' && content.verdict.label !== 'insufficient') {
    content.verdict = { ...content.verdict, label: 'insufficient' };
  }

  return { content, status, issues, repairable, fatal };
}
