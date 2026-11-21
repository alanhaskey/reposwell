/**
 * README 归一化 —— 决定"喂给模型什么"，也就决定了结论质量的上限。
 *
 * 关键约束：清洗时**不删行**，只把行内噪音抹掉。这样 evidence 的 `README.md#L12-L40`
 * 永远指向原文真实行号，用户点开 GitHub 就能核对。行号一旦漂移，"引用可核"就失效了。
 *
 * 截断是结构化的，不是截前 N 个字：优先保留「简介 + 局限/已知问题 + 安装使用」，
 * 最先丢弃的是贡献指南、更新日志、致谢、赞助商——这些对判断"要不要用"零贡献。
 */
import type { Evidence, ReadmeLang } from '../types/domain.ts';

const CHAR_BUDGET = 40_000;
/** 单段上限：一个超长段落不许吃掉全部预算，否则「局限」这类短小高价值段会被挤掉。 */
const SECTION_CHARS = 8_000;

/**
 * 噪音清洗表。每条自带替换值——早期版本对所有条目统一用 '$1'，
 * 导致没有捕获组的正则（如 <img>）把字面量 "$1" 写进正文。
 */
const NOISE_INLINE: [RegExp, string][] = [
  [/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, ''], // 徽章链接（必须先于图片）
  [/!\[[^\]]*\]\([^)]*\)/g, ''], // markdown 图片
  [/\[\]\([^)]*\)/g, ''], // 清理后残留的空链接
  [/<img[^>]*>/gi, ''],
  [/<!--[\s\S]*?-->/g, ''],
  [/<\/?[a-z][^>]*>/gi, ''],
  [/\[([^\]]+)\]\((?:https?:)?\/\/[^)]+\)/g, '$1'], // 链接只留文字
];

const HIGH_SIGNAL =
  /(limitation|known\s*issue|caveat|not\s*support|trade-?\s*off|why\s|design|comparison|faq|局限|限制|不足|不支持|缺点|已知问题|取舍)/i;
const MID_SIGNAL =
  /(install|getting\s*started|quick\s*start|usage|example|tutorial|安装|使用|示例|快速开始|上手)/i;
const LOW_SIGNAL =
  /(contribut|changelog|license|acknowledg|sponsor|star\s*history|community|code\s*of\s*conduct|贡献|更新日志|许可|致谢|赞助)/i;

export interface ReadmeSection {
  heading: string;
  startLine: number; // 1-based, 含
  endLine: number; // 1-based, 含
  text: string;
  score: number;
  kept: boolean;
}

export interface NormalizedReadme {
  /** 清洗后仍与原文行号对齐的全文，用于展示。 */
  fullText: string;
  bytes: number;
  sections: ReadmeSection[];
  evidence: Evidence[];
  truncated: boolean;
}

export function stripNoise(line: string): string {
  let out = line;
  for (const [re, replacement] of NOISE_INLINE) out = out.replace(re, replacement);
  return out.replace(/[ \t]+$/g, '');
}

export function detectReadmeLang(path: string, text: string): ReadmeLang {
  const sample = text.slice(0, 3000);
  const cjk = (sample.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const denom = Math.max(1, Math.min(sample.length, 3000));
  const cjkRatio = cjk / denom;
  const zhInPath = /(\.|_|-)(zh|cn|zh[-_]?cn|zh[-_]?hans|chinese)(\.|$)/i.test(path) || /中文/.test(path);
  if (zhInPath) return 'zh';
  if (cjkRatio > 0.12) return 'zh';
  if (/[\u0400-\u04ff]/.test(sample.slice(0, 500))) return 'other';
  return cjk === 0 && /[a-zA-Z]/.test(sample) ? 'en' : cjkRatio > 0.02 ? 'other' : 'en';
}

function scoreHeading(heading: string, index: number): number {
  if (index === 0 && heading === '（开头）') return 100;
  if (HIGH_SIGNAL.test(heading)) return 90;
  if (LOW_SIGNAL.test(heading)) return 10;
  if (MID_SIGNAL.test(heading)) return 60;
  return 40;
}

/** 按标题切段，行号取自原文。 */
export function splitSections(raw: string): { heading: string; startLine: number; endLine: number; text: string }[] {
  const lines = raw.split('\n');
  const cleaned = lines.map(stripNoise);
  const boundaries: { heading: string; line: number }[] = [];

  for (let i = 0; i < cleaned.length; i++) {
    const line = cleaned[i] ?? '';
    const m = /^(#{1,3})\s+(.{1,80})$/.exec(line);
    if (m) boundaries.push({ heading: (m[2] ?? '').trim(), line: i });
  }

  if (boundaries.length === 0) {
    return [{ heading: '（开头）', startLine: 1, endLine: cleaned.length, text: cleaned.join('\n') }];
  }

  const sections: { heading: string; startLine: number; endLine: number; text: string }[] = [];
  const first = boundaries[0]!;
  if (first.line > 0) {
    const preamble = cleaned.slice(0, first.line);
    if (preamble.join('').trim() !== '') {
      sections.push({
        heading: '（开头）',
        startLine: 1,
        endLine: first.line,
        text: preamble.join('\n'),
      });
    }
  }

  boundaries.forEach((b, idx) => {
    const next = boundaries[idx + 1];
    const endLine = next ? next.line : cleaned.length;
    sections.push({
      heading: b.heading,
      startLine: b.line + 1,
      endLine,
      text: cleaned.slice(b.line, endLine).join('\n'),
    });
  });

  return sections;
}

export interface NormalizeOptions {
  charBudget?: number;
  sectionChars?: number;
}

export function normalizeReadme(path: string, raw: string, options: NormalizeOptions = {}): NormalizedReadme {
  const charBudget = options.charBudget ?? CHAR_BUDGET;
  const sectionChars = options.sectionChars ?? SECTION_CHARS;
  const base = splitSections(raw);
  const sections: ReadmeSection[] = base.map((s, i) => ({
    ...s,
    score: scoreHeading(s.heading, i),
    kept: false,
  }));

  // 首段（简介/定位）无条件保留：它承载「这是什么」，用分数贪心会把它饿死。
  let used = 0;
  if (sections.length > 0) {
    const first = sections[0]!;
    first.kept = true;
    used += Math.min(first.text.length, sectionChars);
  }

  // 其余按价值贪心选入，直到预算用尽；最后按原文顺序回排，保证 evidence 可读。
  const order = sections
    .slice(1)
    .sort((a, b) => b.score - a.score || a.startLine - b.startLine);
  for (const section of order) {
    const len = Math.min(section.text.length, sectionChars);
    if (used + len > charBudget) continue;
    section.kept = true;
    used += len;
  }

  const kept = sections.filter((s) => s.kept).sort((a, b) => a.startLine - b.startLine);
  const evidence: Evidence[] = kept
    .filter((s) => s.text.trim() !== '')
    .map((s) => ({
      kind: 'readme',
      ref: `${path}#L${s.startLine}-L${s.endLine}`,
      text: `## ${s.heading}\n${s.text.trim().slice(0, sectionChars)}`,
    }));

  return {
    fullText: sections.map((s) => stripNoise(s.text)).join('\n'),
    bytes: Buffer.byteLength(raw, 'utf8'),
    sections,
    evidence,
    truncated: kept.length < sections.length,
  };
}
