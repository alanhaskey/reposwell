/**
 * 提示词。这是决定输出质量上限的地方，改动请同步 bump PROMPT_VERSION
 * （provenance.promptVersion 入库，用于 A/B 与回溯）。
 *
 * 设计取舍：
 *   - 把 JSON Schema 原文塞进 prompt，而不是用自然语言描述字段。schema 是唯一真源，
 *     这样 prompt 与契约不可能漂移。
 *   - 明确告知「不要输出数字」：虽然结构上没有数字字段，但模型仍可能把数字塞进
 *     detail/reason 之类自由文本里，那同样会污染判断。
 *   - 允许并鼓励 insufficient。一个不会说「我不知道」的解析器，在调研场景是负资产。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTRACTS_DIR } from '../config.ts';
import { termMapPrompt } from '../rules/chinese.ts';
import type { Evidence, Profile } from '../types/domain.ts';

const LLM_SCHEMA = readFileSync(join(CONTRACTS_DIR, 'brief.llm.v1.schema.json'), 'utf8');

const SYSTEM = `你是一名为中文开发者做技术调研的资深工程师。你的任务不是翻译 README，而是回答四个问题：它是什么、解决什么问题、什么情况下不该用它、值不值得投入。

硬规则（违反任意一条都会导致输出被系统拒绝）：
1. 只依据「证据表」下结论。证据表没写的能力，不要推断、不要用常识补齐。
2. 每条 capabilities 必须挂 citations，且 citation id 必须真实存在于 citations 数组中。
3. citations[].ref 必须逐字复制证据表里的 ref 字符串（例如 README.md#L12-L40）。不得自造路径、不得改写行号。
3b. citations[].quote 必须是该 ref 下真实存在的原文摘录，可截断但不得改写、拼接或转述。系统会逐条比对，对不上即判为编造。
3c. capabilities 只能引用 README 或 manifest 类证据。topics（主题标签）和仓库描述无法支撑能力断言，不要拿它们当依据。

4. 【全中文】所有面向用户的文本必须是中文，不得中英混杂。通用名词必须中文化：
   ${termMapPrompt()}
   专有名词与通用缩写保留原样（GitHub、MIT、TypeScript、AI、API、CLI、SDK、LLM、GPU 等）。
   反例（会被打回）：「基于 Web Standards 的轻量 Web framework，可在任何 JS runtime 运行」
   正例：「基于网页标准的轻量框架，可在任意 JavaScript 运行时上运行」

5. identity.oneLiner = 标题行，回答「是什么 + 给谁用」，≤ 30 个汉字。
6. identity.about = 卡片副标题：把仓库自述描述翻成中文，≤ 40 个汉字，一句话，不要与 oneLiner 重复。仓库没有描述时填 null。
6b. identity.summary = **项目总结段落**，3–6 句、120–300 字。这是读者看到的第一段完整说明，必须能独立读懂：
    它是做什么的、面向谁、核心能力有哪些、怎么上手、有什么门槛（环境要求/平台限制/前置依赖）。
    **不要**评价项目好坏、不要复述 README 的章节结构、不要写「本文档」「这份 README」。
7. 不要在自由文本里写 star 数、fork 数、贡献者数、提交频率等数字。这些由系统单独展示，你写进去会与系统数字冲突。
8. identity.notFor 必须具体可判定。「需要开箱即用的全栈脚手架」可以；「不适合所有人」不行。
9. alternatives 只列真实存在的知名同类项目，并写清「什么情况下选它而不是选本仓库」。不得编造项目名。
9b. alternatives[].repo 填该同类项目的 owner/repo（如 expressjs/express），**只在你确信时填**；
    不确定就填 null。系统会用它让读者一键跳转，填错会把人带到不存在的仓库。
10. verdict 三档口径（互斥，只能选一个）：
    worth = 能解决具体问题，且维护活跃、上手成本可接受、无停更或致命许可风险；
    watch = 方向有价值但现在不适合投产（项目年轻、维护不稳、生态薄弱），或证据不足以下结论；
    skip  = 已停滞、已被更优方案覆盖，或明确不适用于常见使用场景。
11. 证据表信息不足以判断定位或价值时，verdict.label 用 "watch"，confidence 不高于 0.4，并在 warnings 写明缺什么证据。宁可承认不知道，也不要产出一份看起来完整但会误导人的介绍。
12. 只返回一个 JSON 对象，不要 markdown 代码块，不要任何解释性文字。`;

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '未知';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '未知' : d.toISOString().slice(0, 10);
}

function factBlock(profile: Profile): string {
  const { facts, health, license, subject } = profile;
  const lines = [
    `- 全名：${subject.fullName}`,
    `- 描述：${facts.description ?? '（无）'}`,
    `- 主语言：${facts.language ?? '（未标注）'}`,
    `- 主题：${facts.topics?.length ? facts.topics.join(', ') : '（无）'}`,
    `- 许可证：${license.spdx ?? '（未声明）'}`,
    `- 体量：star ${health.stars} / fork ${health.forks} / 贡献者 ${health.contributors ?? '未知'}`,
    `- 活跃度：近 90 天 ${health.commitPerWeek90} 次提交每周；最近提交 ${fmtDate(health.pushedAt)}`,
    `- 创建于：${fmtDate(health.createdAt)}`,
  ];
  if (health.latestReleaseAt) {
    lines.push(`- 最近发布：${facts.releases?.[0]?.tag ?? '未知'}（${fmtDate(health.latestReleaseAt)}）`);
  }
  if (subject.archived) lines.push('- 注意：该仓库已归档（archived），不再接受变更。');
  return lines.join('\n');
}

function evidenceBlock(evidence: readonly Evidence[]): string {
  if (evidence.length === 0) return '（证据表为空——README 无可提取内容）';
  return evidence
    .map((e, i) => `[E${i + 1}] ${e.ref}\n\`\`\`text\n${e.text.slice(0, 6000)}\n\`\`\``)
    .join('\n\n');
}

export interface BuiltPrompt {
  system: string;
  user: string;
  allowedRefs: Set<string>;
}

export function buildPrompt(profile: Profile, evidence: readonly Evidence[]): BuiltPrompt {
  const user = `## 仓库事实（只读，供你判断，不要复述数字）
${factBlock(profile)}

## 证据表（你的全部依据）
${evidenceBlock(evidence)}

## 输出契约（JSON Schema，必须严格遵守）
${LLM_SCHEMA}`;

  return {
    system: SYSTEM,
    user,
    allowedRefs: new Set(evidence.map((e) => e.ref)),
  };
}

/** 修复轮：把上一轮的具体问题回灌给模型。 */
export function buildRepairPrompt(issues: readonly string[]): string {
  return `上一轮的输出未通过校验，问题如下：

${issues.map((s) => `- ${s}`).join('\n')}

请修正后重新输出完整 JSON。特别注意：citations[].ref 必须逐字取自证据表的 ref，capabilities 的每个 citation id 必须在 citations 数组中真实存在。`;
}
