/**
 * 多仓库对比：回答「这几个之间怎么选」。
 *
 * 只做**已有结论**的对比，不为了对比重新解析——那是几倍的模型成本。
 * 客观指标来自 profile（程序算），判断来自已存的 brief（模型写过但已被闸门校验过）。
 * 两者并排展示，读者自己看哪一列更可信。
 *
 * 可选的「怎么选」总结由模型写，但只喂给它这张表里的内容，不许引入表外信息。
 */
import type { Profile } from '../types/domain.ts';

export interface CompareColumn {
  fullName: string;
  htmlUrl: string;
  analyzedAt: string | null;
  degraded: boolean;
  hasAnalysis: boolean;
}

export type CompareCell = string | number | null;

export interface CompareRow {
  key: string;
  label: string;
  /** 分组：客观指标 / 判断结论 */
  group: 'facts' | 'judgement';
  values: CompareCell[];
  /** 数值型行，前端可高亮最优值 */
  best?: 'high' | 'low';
}

interface BriefLike {
  identity?: {
    oneLiner?: string;
    kind?: string;
    summary?: string;
    problemsSolved?: string[];
    notFor?: string[];
  };
  capabilities?: { name?: string }[];
  adoption?: { entryCost?: string; docsQuality?: string; breakingChangeRisk?: string };
  verdict?: { label?: string; reason?: string; bestFor?: string };
  alternatives?: unknown[];
  confidence?: number;
}

export interface CompareInput {
  profile: Profile;
  brief: BriefLike | null;
  analyzedAt: string | null;
  degraded: boolean;
}

const ENTRY: Record<string, string> = { low: '低', medium: '中', high: '高' };
const DOCS: Record<string, string> = { excellent: '优秀', ok: '一般', poor: '薄弱' };
const RISK: Record<string, string> = { low: '低', medium: '中', high: '高' };
const LABEL: Record<string, string> = { worth: '值得用', watch: '观望', skip: '不建议' };
const KIND: Record<string, string> = {
  framework: '框架',
  library: '库',
  app: '应用',
  cli: '命令行',
  plugin: '插件',
  other: '其他',
};

function days(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((Date.now() - t) / 86_400_000));
}

export function buildComparison(inputs: CompareInput[]): {
  columns: CompareColumn[];
  rows: CompareRow[];
  warnings: string[];
} {
  const columns: CompareColumn[] = inputs.map((it) => ({
    fullName: it.profile.subject.fullName,
    htmlUrl: it.profile.subject.htmlUrl,
    analyzedAt: it.analyzedAt,
    degraded: it.degraded,
    hasAnalysis: Boolean(it.brief),
  }));

  const warnings: string[] = [];
  const missing = columns.filter((c) => !c.hasAnalysis).map((c) => c.fullName);
  if (missing.length > 0) {
    warnings.push(`这些仓库还没有解析结论，只能对比客观指标：${missing.join('、')}`);
  }

  const row = (
    key: string,
    label: string,
    group: CompareRow['group'],
    values: CompareCell[],
    best?: CompareRow['best'],
  ): CompareRow => ({ key, label, group, values, ...(best ? { best } : {}) });

  // 顺序必须是「所有判断结论 → 所有客观指标」：
  // 前端按 group 变化插分组标题，中间的判断行再出现一次会插出第二个表头。
  const rows: CompareRow[] = [
    row('oneLiner', '一句话定位', 'judgement', inputs.map((it) => it.brief?.identity?.oneLiner ?? null)),
    row('kind', '项目形态', 'judgement', inputs.map((it) => KIND[it.brief?.identity?.kind ?? ''] ?? null)),
    row('verdict', '判断', 'judgement', inputs.map((it) => LABEL[it.brief?.verdict?.label ?? ''] ?? null)),
    row('bestFor', '最适合', 'judgement', inputs.map((it) => it.brief?.verdict?.bestFor ?? null)),
    row('verdictReason', '判断理由', 'judgement', inputs.map((it) => it.brief?.verdict?.reason ?? null)),
    row('entryCost', '上手成本', 'judgement', inputs.map((it) => ENTRY[it.brief?.adoption?.entryCost ?? ''] ?? null)),
    row('docs', '文档质量', 'judgement', inputs.map((it) => DOCS[it.brief?.adoption?.docsQuality ?? ''] ?? null)),
    row('breaking', '破坏性变更风险', 'judgement', inputs.map((it) => RISK[it.brief?.adoption?.breakingChangeRisk ?? ''] ?? null)),
    row('capabilities', '能力条数', 'judgement', inputs.map((it) => it.brief?.capabilities?.length ?? null)),

    row('stars', 'Star', 'facts', inputs.map((it) => it.profile.health.stars), 'high'),
    row('commits', '提交/周(90天)', 'facts', inputs.map((it) => it.profile.health.commitPerWeek90), 'high'),
    row('contributors', '贡献者', 'facts', inputs.map((it) => it.profile.health.contributors ?? null), 'high'),
    row('openIssues', '待处理 Issue', 'facts', inputs.map((it) => it.profile.health.openIssues), 'low'),
    row('releaseCadence', '发版间隔(天)', 'facts', inputs.map((it) => it.profile.health.releaseCadenceDays ?? null), 'low'),
    row('updated', '最近更新', 'facts', inputs.map((it) => {
      const d = days(it.profile.health.pushedAt);
      return d === null ? null : d === 0 ? '今天' : `${d} 天前`;
    })),
    row('created', '创建于', 'facts', inputs.map((it) => {
      const iso = it.profile.health.createdAt;
      return iso ? iso.slice(0, 10) : null;
    })),
    row('license', '许可证', 'facts', inputs.map((it) => it.profile.license?.spdx ?? null)),
    row('language', '主语言', 'facts', inputs.map((it) => it.profile.facts.language ?? null)),
  ];

  // 全部为空的维度直接去掉，避免大段空白
  return { columns, rows: rows.filter((r) => r.values.some((v) => v !== null && v !== '')), warnings };
}

/** 给模型的对比摘要：只有这张表里的东西。 */
export function comparePrompt(columns: CompareColumn[], rows: CompareRow[]): string {
  const head = columns.map((c) => c.fullName).join(' | ');
  const body = rows
    .map((r) => `${r.label}: ${r.values.map((v) => (v === null ? '（无）' : String(v))).join(' | ')}`)
    .join('\n');

  return `你在帮一个人做技术选型。下面是 ${columns.length} 个项目的对比数据：

项目: ${head}
${body}

请写 3–5 句中文，说明这几个项目分别适合什么情况、他该怎么选。
硬性要求：
- 只能使用上面表格里的信息，不许补充表格之外的任何事实（版本号、性能、社区评价等）
- 不许出现表格里没有的项目名
- 不要复述数据，给出取舍判断
- 直接输出正文，不要标题、不要 markdown 列表`;
}
