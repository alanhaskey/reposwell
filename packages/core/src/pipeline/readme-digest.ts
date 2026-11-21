/**
 * README 导读 —— 与 brief 并行的独立任务。
 *
 * 输入只有 README 章节，不读 brief 的任何结论。这是刻意的：让第二个模型读二手结论，
 * 既省不下上下文（它仍要看原文才能写得准），又多传一层失真。
 *
 * 它回答的是「怎么读这份 README」，而不是「这个项目好不好」——后者是 brief 的职责。
 * 中文 README 同样要走这一步：写得差的中文 README 一样需要导读和质量评估。
 */
import type { LlmProvider } from '../llm/provider.ts';
import { normalizeReadme } from '../normalize/readme.ts';
import { lintChinese } from '../rules/chinese.ts';
import { termMapPrompt } from '../rules/chinese.ts';
import { validateReadmeDigest } from '../validate/contracts.ts';
import type { Profile, ReadmeDigest, ReadmeSectionDigest } from '../types/domain.ts';

export const README_PROMPT_VERSION = 'readme-v1.0.0';

const MAX_ATTEMPTS = 2;
/** 送给模型的 README 原文预算：导读只需看懂每节讲什么，不必逐字。 */
const SECTION_CHARS = 700;
const TOTAL_CHARS = 9_000;

const SYSTEM = `你为中文开发者写 README 导读。目标不是复述项目，而是让读者知道「这份文档该怎么读、哪里有坑」。

规则：
1. sections[].heading 必须逐字照抄给定清单里的标题，不得改写、不得翻译、不得新增清单外的标题。
2. sections[].digest 是这一节的中文一句话（≤ 40 字），说明它讲了什么。
3. important = true 仅限「不看会踩坑」的章节：安装步骤、已知限制、破坏性变更、迁移指南、安全注意。其余为 false。
4. summary 用两到三句话讲清：这份 README 的信息密度如何、最该先看哪一节。不要重复项目定位。
5. quality.level：thin=几乎没有可用信息；ok=能看懂但缺关键环节；rich=安装、用法、限制都讲清楚。
6. quality.issues 写这份 README **自己缺什么**，必须具体（「没有安装步骤」可以；「不够详细」不行）。每条不超过 30 字，最多 4 条；没有明显缺失时给空数组。
7. 全中文，术语按映射本地化：${termMapPrompt()}
   专有名词与通用缩写保留（GitHub、MIT、TypeScript、API、CLI、SDK、LLM 等）。
8. 只返回一个 JSON 对象，符合给定 schema，不要 markdown 围栏。`;

interface SectionInput {
  heading: string;
  ref: string | null;
  excerpt: string;
}

function collectSections(readmePath: string, text: string): SectionInput[] {
  const nav = normalizeReadme(readmePath, text);
  const out: SectionInput[] = [];
  let used = 0;

  for (const section of nav.sections) {
    if (section.text.trim() === '') continue;
    const refMatch = nav.evidence.find((e) => e.ref.includes(`#L${section.startLine}-`));
    const excerpt = section.text.trim().slice(0, SECTION_CHARS);
    if (used + excerpt.length > TOTAL_CHARS) break;
    used += excerpt.length;
    out.push({ heading: section.heading, ref: refMatch?.ref ?? null, excerpt });
  }
  return out;
}

function buildUser(sections: readonly SectionInput[]): string {
  // 用 JSON 而不是「[1] 标题：xxx」这种行文格式：后者会让模型把「标题：」当成字段内容的一部分。
  const payload = sections.map((s, i) => ({ index: i + 1, heading: s.heading, content: s.excerpt }));
  return `以下是 README 的章节（共 ${sections.length} 节）。heading 字段就是你要原样返回的标题：
${JSON.stringify(payload, null, 1)}`;
}

const SCHEMA_HINT = `{
  "schemaVersion": "readme/1",
  "summary": "<两到三句中文总结，不超过 200 字>",
  "quality": { "level": "thin 或 ok 或 rich", "issues": ["<具体缺失，没有就空数组>"] },
  "sections": [
    { "heading": "<必须与输入 JSON 里某个 heading 完全一致>", "ref": null, "digest": "<中文一句话，不超过 40 字>", "important": false }
  ]
}`;

export interface ReadmeDigestDeps {
  provider: LlmProvider;
}

export async function analyzeReadme(
  profile: Profile,
  readme: { path: string; text: string },
  deps: ReadmeDigestDeps,
): Promise<{ digest: ReadmeDigest | null; issues: string[] }> {
  const issues: string[] = [];
  const sections = collectSections(readme.path, readme.text);

  if (sections.length === 0) {
    return { digest: null, issues: ['README 无可提取章节，跳过导读'] };
  }

  const allowedHeadings = new Set(sections.map((s) => s.heading));
  const allowedRefs = new Set(sections.map((s) => s.ref).filter((r): r is string => Boolean(r)));
  const user = `${buildUser(sections)}\n\n## 输出契约（必须严格遵守）\n${SCHEMA_HINT}`;

  const started = Date.now();
  let attempts = 0;
  let lastIssues: string[] = [];

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    attempts = attempt;
    const prompt = attempt === 1 ? user : `${user}\n\n上一轮问题：\n${lastIssues.map((i) => `- ${i}`).join('\n')}\n请修正后重新输出完整 JSON。`;

    let raw: unknown;
    let model: string | null = null;
    let tokensIn: number | null = null;
    let tokensOut: number | null = null;

    try {
      const res = await deps.provider.complete({ system: SYSTEM, user: prompt });
      raw = res.json;
      model = res.model;
      tokensIn = res.tokensIn ?? null;
      tokensOut = res.tokensOut ?? null;
    } catch (err) {
      issues.push(`README 导读调用失败：${(err as Error).message}`);
      continue;
    }

    const schemaErrors = validateReadmeDigest(raw);
    if (schemaErrors.length > 0) {
      lastIssues = schemaErrors.slice(0, 5);
      issues.push(`README 导读输出不符合契约（${schemaErrors.length} 处）：${schemaErrors.slice(0, 4).join(' | ')}`);
      continue;
    }

    const parsed = raw as ReadmeDigest;
    const fixes: string[] = [];

    // 标题必须来自给定清单：否则界面上的导语会对不上真实章节
    const sectionsOut: ReadmeSectionDigest[] = [];
    for (const s of parsed.sections) {
      if (!allowedHeadings.has(s.heading)) {
        fixes.push(`章节标题不在清单内：${s.heading}`);
        continue;
      }
      const safeRef = s.ref && allowedRefs.has(s.ref) ? s.ref : null;
      const hits = lintChinese(s.digest);
      if (hits.length > 0) fixes.push(`导语中英混杂：${s.digest.slice(0, 20)}`);
      sectionsOut.push({ heading: s.heading, ref: safeRef, digest: s.digest, important: s.important });
    }

    if (sectionsOut.length === 0) {
      lastIssues = fixes.length > 0 ? fixes : ['没有任何有效章节'];
      issues.push('README 导读未产出有效章节');
      continue;
    }

    for (const hit of lintChinese(parsed.summary)) {
      fixes.push(`总结中英混杂：${hit.term}→${hit.suggestion}`);
    }

    return {
      digest: {
        schemaVersion: 'readme/1',
        provenance: {
          status: fixes.length > 0 ? 'degraded' : 'ok',
          promptVersion: README_PROMPT_VERSION,
          model,
          generatedAt: new Date().toISOString(),
          latencyMs: Date.now() - started,
          attempts,
          tokensIn,
          tokensOut,
          cacheHit: false,
          degradeReason: fixes.length > 0 ? fixes.slice(0, 3).join('; ') : null,
        },
        summary: parsed.summary,
        quality: parsed.quality,
        sections: sectionsOut,
      },
      issues: [...issues, ...fixes],
    };
  }

  return { digest: null, issues: issues.length > 0 ? issues : ['README 导读未产出结果'] };
}
