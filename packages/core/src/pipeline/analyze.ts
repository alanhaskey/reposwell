/**
 * 解析阶段：证据装配 → 模型调用 → 校验/修复 → 组装 brief。
 *
 * 修复循环的边界很清楚：只修「结构」，不修「观点」。模型说 A 项目比 B 好，
 * 系统不干涉；模型把 citation 指向不存在的行号，系统打回重写。混淆这两件事，
 * 要么放过幻觉，要么变成替模型输出观点。
 */
import type { GhClient } from '../github/client.ts';
import type { ResolvedTarget } from '../github/resolve.ts';
import { normalizeReadme } from '../normalize/readme.ts';
import { buildPrompt, buildRepairPrompt } from '../llm/prompt.ts';
import { LlmError, type LlmProvider } from '../llm/provider.ts';
import {
  gate,
  PROMPT_VERSION,
  validateBriefContent,
  validateBrief,
  type GateContext,
} from '../validate/contracts.ts';
import type { Brief, BriefContent, BriefStatus, Evidence, Profile } from '../types/domain.ts';

export interface AnalyzeDeps {
  provider: LlmProvider;
  client: GhClient;
  target: ResolvedTarget;
  manifestCandidates: readonly string[];
}

export interface AnalyzeOutcome {
  brief: Brief | null;
  issues: string[];
  evidenceCount: number;
}

const MAX_ATTEMPTS = 3;

export async function analyze(
  profile: Profile,
  readme: { path: string; text: string } | null,
  deps: AnalyzeDeps,
): Promise<AnalyzeOutcome> {
  const issues: string[] = [];

  if (!readme) {
    return { brief: null, issues: ['没有 README，无法解析'], evidenceCount: 0 };
  }

  const normalized = normalizeReadme(readme.path, readme.text);
  if (normalized.truncated) {
    issues.push(`README 已结构化截断：保留 ${normalized.evidence.length}/${normalized.sections.length} 段`);
  }

  const evidence: Evidence[] = [...normalized.evidence];
  const manifest = await loadManifest(deps);
  if (manifest) evidence.push(manifest);

  if (profile.facts.topics?.length) {
    evidence.push({
      kind: 'topics',
      ref: 'topics',
      text: `仓库主题标签：${profile.facts.topics.join(', ')}`,
    });
  }
  if (profile.facts.releases?.length) {
    evidence.push({
      kind: 'releases',
      ref: 'releases',
      text: profile.facts.releases.map((r) => `${r.tag} @ ${r.publishedAt.slice(0, 10)}`).join('\n'),
    });
  }
  if (profile.facts.description) {
    evidence.push({ kind: 'meta', ref: 'meta', text: `仓库描述：${profile.facts.description}` });
  }

  if (evidence.length === 0) {
    return { brief: null, issues: ['证据表为空，拒绝在无依据情况下生成结论'], evidenceCount: 0 };
  }

  const prompt = buildPrompt(profile, evidence);
  const gateCtx: GateContext = {
    allowedRefs: prompt.allowedRefs,
    evidenceText: new Map(evidence.map((e) => [e.ref, e.text])),
    readmeBytes: profile.quality.readmeBytes,
    fromManifest: manifest !== null,
  };

  const started = Date.now();
  let content: BriefContent | null = null;
  let status: BriefStatus = 'failed';
  let model: string | null = null;
  let tokensIn: number | null = null;
  let tokensOut: number | null = null;
  let attempts = 0;
  let lastIssues: string[] = [];

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    attempts = attempt;
    const user = attempt === 1 ? prompt.user : `${prompt.user}\n\n${buildRepairPrompt(lastIssues)}`;

    let raw: unknown;
    try {
      const res = await deps.provider.complete({ system: prompt.system, user });
      raw = res.json;
      model = res.model;
      tokensIn = (tokensIn ?? 0) + (res.tokensIn ?? 0);
      tokensOut = (tokensOut ?? 0) + (res.tokensOut ?? 0);
    } catch (err) {
      const retryable = err instanceof LlmError ? err.retryable : false;
      issues.push(`第 ${attempt} 次模型调用失败：${(err as Error).message}`);
      if (!retryable) break;
      continue;
    }

    const schemaErrors = validateBriefContent(raw);
    if (schemaErrors.length > 0) {
      lastIssues = schemaErrors.slice(0, 8);
      issues.push(`第 ${attempt} 次输出不符合契约（${schemaErrors.length} 处）：${schemaErrors.slice(0, 4).join(' | ')}`);
      continue;
    }

    const result = gate(structuredClone(raw) as BriefContent, gateCtx);
    if (result.fatal) {
      lastIssues = result.issues;
      issues.push(`第 ${attempt} 次输出无可信证据，判废`);
      continue;
    }

    content = result.content;
    status = result.status;
    lastIssues = result.repairable;
    issues.push(...result.issues);
    // 只有模型能改的问题才值得再问一轮；钳制类裁决重试也不会有不同结果
    if (result.repairable.length === 0) break;
  }

  if (!content) {
    issues.push('模型未能产出可用结论：brief 置空，仅保留 profile');
    return { brief: null, issues, evidenceCount: evidence.length };
  }

  const brief: Brief = {
    schemaVersion: 'brief/1',
    provenance: {
      status,
      promptVersion: PROMPT_VERSION,
      model,
      generatedAt: new Date().toISOString(),
      sourcesUsed: [...new Set(evidence.map((e) => e.kind))],
      cacheHit: false,
      cacheKey: null,
      tokensIn,
      tokensOut,
      latencyMs: Date.now() - started,
      attempts,
      degradeReason: status === 'ok' ? null : lastIssues.slice(0, 3).join('; ') || null,
    },
    content: { ...content, warnings: mergeWarnings(content.warnings, issues) },
  };

  const errors = validateBrief(brief);
  if (errors.length > 0) {
    issues.push(...errors.map((e) => `最终产物未过契约：${e}`));
    return { brief: null, issues, evidenceCount: evidence.length };
  }

  return { brief, issues, evidenceCount: evidence.length };
}

function mergeWarnings(existing: string[], issues: readonly string[]): string[] {
  const fromIssues = issues.filter((i) => i.includes('截断')).map((i) => i.slice(0, 120));
  return [...new Set([...existing, ...fromIssues])].slice(0, 6);
}

async function loadManifest(deps: AnalyzeDeps): Promise<Evidence | null> {
  const path = deps.manifestCandidates[0];
  if (!path) return null;
  const file = await deps.client
    .getFileText(deps.target.owner, deps.target.name, path, 'HEAD')
    .catch(() => null);
  if (!file) return null;
  return { kind: 'manifest', ref: path, text: summarizeManifest(path, file.text) };
}

export function summarizeManifest(path: string, text: string): string {
  if (path === 'package.json') {
    try {
      const pkg = JSON.parse(text) as Record<string, unknown>;
      const deps = Object.keys((pkg['dependencies'] as Record<string, unknown>) ?? {});
      const scripts = Object.keys((pkg['scripts'] as Record<string, unknown>) ?? {});
      const lines = [
        `name: ${String(pkg['name'] ?? '')}`,
        `type: ${String(pkg['type'] ?? 'commonjs')}`,
        `bin: ${pkg['bin'] ? '有' : '无'}`,
        `engines: ${JSON.stringify(pkg['engines'] ?? {})}`,
        `dependencies (${deps.length}): ${deps.slice(0, 20).join(', ')}`,
        `scripts: ${scripts.join(', ')}`,
      ];
      return lines.join('\n');
    } catch {
      return text.slice(0, 1500);
    }
  }
  return text.slice(0, 2000);
}
