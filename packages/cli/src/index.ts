#!/usr/bin/env node
/**
 * ga —— 命令行入口。
 *
 * 输出刻意贴着 brief 契约排列，不做二次裁剪：终端看到的字段集与 Web/agent 拿到的一致。
 * 这是「三效合一」的最小验证——如果 CLI 和 UI 展示的字段不一样，说明契约没被真正遵守。
 */
import { parseArgs } from 'node:util';
import {
  run,
  DeepSeekProvider,
  autoMockProvider,
  DEFAULT_DB_PATH,
  PROMPT_VERSION,
  type RepoView,
} from '@ga/core';

const USAGE = `RepoSwell · ga —— GitHub 中文解析

用法：
  ga analyze <owner/repo | github.com URL> [选项]

选项：
  --json        输出完整 RepoView（profile + brief）
  --force       重新抓取仓库并重新生成判断和导读
  --no-cache    同 --force，兼容旧命令
  --mock        用离线 mock provider（不调用真实模型，仅联调）
  --db <path>   本地库路径（默认 ${DEFAULT_DB_PATH}）
  -h, --help    显示帮助

环境变量：
  GITHUB_TOKEN      只读公开数据即可；不填走匿名配额（60 次/小时）
  DEEPSEEK_API_KEY  不填则只产出 profile，不生成 brief
`;

async function main(): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        json: { type: 'boolean', default: false },
        force: { type: 'boolean', default: false },
        'no-cache': { type: 'boolean', default: false },
        mock: { type: 'boolean', default: false },
        db: { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (err) {
    console.error((err as Error).message);
    console.error(USAGE);
    return 2;
  }

  const { values, positionals } = parsed;
  if (values.help || positionals.length === 0) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }

  const [command, target] = positionals;
  if (command !== 'analyze' || !target) {
    console.error(`未知命令：${positionals.join(' ')}`);
    console.error(USAGE);
    return 2;
  }

  const apiKey = process.env['DEEPSEEK_API_KEY'];
  const token = process.env['GITHUB_TOKEN'];

  const view = await run(target, {
    ...(values.db ? { dbPath: values.db } : {}),
    token,
    force: values.force,
    noCache: values['no-cache'],
    ...(values.mock
      ? { llmFactory: autoMockProvider }
      : apiKey
        ? {
            llmFactory: () =>
              new DeepSeekProvider({
                apiKey,
                ...(process.env['DEEPSEEK_BASE_URL'] ? { baseUrl: process.env['DEEPSEEK_BASE_URL'] } : {}),
                ...(process.env['DEEPSEEK_MODEL'] ? { model: process.env['DEEPSEEK_MODEL'] } : {}),
              }),
          }
        : {}),
  });

  if (values.json) {
    console.log(JSON.stringify(view, null, 2));
  } else {
    render(view);
  }
  return 0;
}

function wrapText(text: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const ch of text) {
    line += ch;
    if (line.length >= width) {
      out.push(line);
      line = '';
    }
  }
  if (line) out.push(line);
  return out;
}

const VERDICT_LABEL: Record<string, string> = {
  worth: '值得看',
  watch: '观望',
  skip: '跳过',
  insufficient: '信息不足',
};

const LEVEL_LABEL: Record<string, string> = { low: '低', medium: '中', high: '高' };

function render(view: RepoView): void {
  const { profile, brief, readme, skipReason, notes } = view;
  const { subject, health, license, facts } = profile;
  const out: string[] = [];

  out.push(`${subject.fullName}  ${brief?.content.identity.oneLiner ?? facts.description ?? ''}`.trimEnd());
  if (brief?.content.identity.about) out.push(`关于  ${brief.content.identity.about}`);
  if (brief?.content.identity.summary) {
    out.push('');
    for (const line of wrapText(brief.content.identity.summary, 72)) out.push(`  ${line}`);
  }
  out.push('');

  if (brief) {
    const c = brief.content;
    const p = brief.provenance;
    const cache = p.cacheHit ? ` · 缓存命中(${p.cacheKey})` : '';
    out.push(`● ${VERDICT_LABEL[c.verdict.label] ?? c.verdict.label}   置信 ${c.confidence.toFixed(2)}${cache}`);
    out.push(`  ${c.verdict.reason}`);
    if (c.verdict.bestFor) out.push(`  最适合：${c.verdict.bestFor}`);
    out.push('');

    if (c.identity.notFor.length > 0) {
      out.push('不适合');
      for (const item of c.identity.notFor) out.push(`  · ${item}`);
      out.push('');
    }

    out.push('能力');
    for (const cap of c.capabilities) {
      const refs = cap.citations.map((id) => c.citations.find((x) => x.id === id)?.ref).filter(Boolean);
      out.push(`  · ${cap.name}  ${cap.detail}`);
      if (refs.length > 0) out.push(`    ${refs.join(' ')}`);
    }
    out.push('');

    if (c.alternatives.length > 0) {
      out.push('同类');
      for (const alt of c.alternatives) out.push(`  · ${alt.name}  ${alt.whenBetter}`);
      out.push('');
    }

    if (c.warnings.length > 0) {
      out.push('警告');
      for (const w of c.warnings) out.push(`  ⚠ ${w}`);
      out.push('');
    }
  } else {
    const why =
      skipReason === 'no_llm'
        ? '未配置 DEEPSEEK_API_KEY，只输出客观档案'
        : '未能生成解析结论';
    out.push(`○ ${why}`);
    out.push('');
  }

  const healthLine = [
    `star ${health.stars}`,
    `fork ${health.forks}`,
    `${health.commitPerWeek90} 提交/周`,
    health.contributors === null ? '贡献者 未知' : `贡献者 ${health.contributors}`,
  ];
  if (health.starsPerDay30 !== null) healthLine.push(`+${health.starsPerDay30}/天`);
  if (health.releaseCadenceDays !== null) healthLine.push(`${health.releaseCadenceDays} 天/版`);
  out.push(`健康  ${healthLine.join(' · ')}`);
  const day = (iso: string) => (iso ? new Date(iso).toISOString().slice(0, 10) : '');
  const dates = [
    health.createdAt ? `创建于 ${day(health.createdAt)}` : null,
    health.pushedAt ? `最近更新 ${day(health.pushedAt)}` : null,
  ].filter(Boolean);
  if (dates.length > 0) out.push(`时间  ${dates.join(' · ')}`);
  out.push(`许可  ${license.spdx ?? '未声明'}（风险 ${license.risk}）${license.summary ? ` — ${license.summary}` : ''}`);
  if (facts.topics?.length) out.push(`主题  ${facts.topics.slice(0, 8).join(', ')}`);

  if (readme) {
    out.push(`README  ${readme.path} · ${(profile.quality.readmeBytes / 1024).toFixed(1)} KB · ${readme.lang}`);
    const d = readme.digest;
    if (d && d.sections.length > 0) {
      const key = d.sections.filter((x) => x.important).map((x) => x.heading);
      if (key.length > 0) out.push(`必看章节  ${key.slice(0, 4).join('、')}`);
    }
  }
  if (brief) {
    out.push(`证据  ${brief.content.citations.length} 条 · prompt ${brief.provenance.promptVersion} · ${brief.provenance.model ?? '?'}`);
  }
  if (notes.length > 0) {
    out.push('');
    for (const n of notes.slice(0, 6)) out.push(`· ${n}`);
  }

  console.log(out.join('\n'));
}

// 用 process.exitCode 而不是 process.exit()：
// 后者会在大输出（--json 几十 KB）尚未 flush 到管道时直接截断，
// 表现为下游拿到半截 JSON，且本地看起来"命令成功"。
main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`错误：${msg}`);
    if (process.env['GA_DEBUG']) console.error(err);
    process.exitCode = 1;
  });

void PROMPT_VERSION;
