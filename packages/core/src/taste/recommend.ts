/**
 * 推荐：候选由程序从 GitHub 搜出并打分，模型只负责「挑哪几个、为什么」。
 *
 * 这个分工是刻意的。让模型自由推荐会得到它凭印象编出来的仓库名——
 * 那些名字可能不存在、可能已归档、可能是它把两个项目记混了。
 * 所以：候选集由我们给，模型输出里的 fullName 必须在候选集内，否则整条丢弃。
 */
import type { GhClient } from '../github/client.ts';
import { searchRepos } from '../github/search.ts';
import type { Taste } from './profile.ts';

export interface Candidate {
  fullName: string;
  description: string | null;
  language: string | null;
  stars: number | null;
  topics: string[];
  /** 确定性匹配分，可复算、可解释。 */
  score: number;
  /** 命中的真实原因，不是模型写的。 */
  reasons: string[];
}

export interface CandidateOptions {
  token?: string;
  /** 已经看过/标星/收藏过的仓库，不再推荐。 */
  seen?: ReadonlySet<string>;
  /** 每个话题搜多少条。 */
  perTopic?: number;
  /** 最终留多少条给模型挑。 */
  keep?: number;
  topics?: number;
}

const MAX_TOPICS = 5;

export async function buildCandidates(taste: Taste, opts: CandidateOptions = {}): Promise<{
  candidates: Candidate[];
  searched: string[];
}> {
  if (taste.confidence === 'insufficient') return { candidates: [], searched: [] };

  const searched = taste.topics.slice(0, opts.topics ?? MAX_TOPICS).map((t) => t.topic);
  if (searched.length === 0) return { candidates: [], searched };

  const perTopic = Math.min(Math.max(opts.perTopic ?? 12, 5), 20);
  const seen = opts.seen ?? new Set<string>();
  const topicWeight = new Map(taste.topics.map((t) => [t.topic, t.score]));
  const topWeight = taste.topics[0]?.score ?? 1;
  const languages = new Set(taste.languages.map((l) => l.language));
  const avoid = new Set(taste.avoid.topics);

  const found = new Map<string, Candidate>();

  await Promise.all(
    searched.map(async (topic) => {
      try {
        const hits = await searchRepos(`topic:${topic} stars:>200`, {
          ...(opts.token ? { token: opts.token } : {}),
          limit: perTopic,
        });
        for (const hit of hits) {
          if (seen.has(hit.fullName) || found.has(hit.fullName)) continue;

          const reasons: string[] = [];
          let score = 0;

          for (const t of hit.topics) {
            const w = topicWeight.get(t);
            if (w) {
              // 按最强偏好归一，避免话题数量多就自动分高
              score += (w / topWeight) * 10;
              if (!reasons.includes(`话题 ${t}`)) reasons.push(`话题 ${t}`);
            }
            if (avoid.has(t)) score -= 8;
          }

          if (hit.language && languages.has(hit.language)) {
            score += 3;
            reasons.push(`语言 ${hit.language}`);
          }

          // 冷启动阶段偏好「还在维护」的项目，但不能盖过口味匹配
          if (typeof hit.stars === 'number' && hit.stars > 1000) score += 1;

          found.set(hit.fullName, {
            fullName: hit.fullName,
            description: hit.description,
            language: hit.language,
            stars: hit.stars,
            topics: hit.topics.slice(0, 8),
            score: Math.round(score * 10) / 10,
            reasons: reasons.slice(0, 3),
          });
        }
      } catch {
        // 单个话题搜失败不影响整体；整体为空时由调用方判断
      }
    }),
  );

  const candidates = [...found.values()]
    .filter((c) => c.score > 0 && c.reasons.length > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.keep ?? 14);

  return { candidates, searched };
}

export interface RecPick {
  fullName: string;
  why: string;
  fit: 'high' | 'medium';
}

/** 推荐理由的长度上限，与 recommend/1 契约保持一致。 */
export const MAX_WHY_CHARS = 90;

/**
 * 按可读边界截断：优先在句末/逗号处切开，避免把一句话砍成半截。
 * 模型超长一两个字是常见现象，不该因此丢掉整份结果。
 */
export function truncateReadable(text: string, max: number): string {
  const s = text.trim();
  if (s.length <= max) return s;
  const head = s.slice(0, max);
  for (let i = head.length - 1; i >= Math.floor(max * 0.7); i--) {
    if ('。！？；，、,.!?;'.includes(head[i]!)) return head.slice(0, i + 1);
  }
  return head;
}

/**
 * 抢救模型输出：能修的修，修不了的丢单条，而不是整份作废。
 *
 * 之前的做法是「Schema 校验不过 → 退回规则排序」，
 * 结果是模型只把某条理由写超一个字符，四条推荐全部被扔，用户体验反而更差。
 * 长度、枚举这类问题属于格式瑕疵，修一下就能用；只有内容本身不合格才该丢。
 */
export function salvagePicks(
  raw: unknown,
  allowed: ReadonlySet<string>,
): { picks: RecPick[]; repairs: string[] } {
  const repairs: string[] = [];
  const rawList = (raw as { picks?: unknown } | null)?.picks;
  if (!Array.isArray(rawList)) return { picks: [], repairs: ['模型没有返回 picks 数组'] };

  const out: RecPick[] = [];
  const seen = new Set<string>();

  for (const item of rawList) {
    const o = (item ?? {}) as Record<string, unknown>;
    const fullName = typeof o['fullName'] === 'string' ? o['fullName'].trim() : '';

    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(fullName)) {
      repairs.push(`丢弃格式非法的条目（${JSON.stringify(fullName).slice(0, 40)}）`);
      continue;
    }
    if (!allowed.has(fullName)) {
      repairs.push(`${fullName} 不在候选列表内，已丢弃`);
      continue;
    }
    if (seen.has(fullName)) continue;
    seen.add(fullName);

    const rawWhy = typeof o['why'] === 'string' ? o['why'].trim() : '';
    if (rawWhy.length === 0) {
      repairs.push(`${fullName} 缺少推荐理由，已丢弃`);
      continue;
    }

    let why = rawWhy;
    if (why.length > MAX_WHY_CHARS) {
      why = truncateReadable(why, MAX_WHY_CHARS);
      repairs.push(`${fullName} 的推荐理由超长（${rawWhy.length} 字），已裁剪到 ${why.length} 字`);
    }
    if (why.length < 8) {
      repairs.push(`${fullName} 的推荐理由过短，已丢弃`);
      continue;
    }

    let fit: RecPick['fit'] = 'medium';
    if (o['fit'] === 'high' || o['fit'] === 'medium') {
      fit = o['fit'];
    } else if (o['fit'] !== undefined) {
      repairs.push(`${fullName} 的契合度取值非法（${String(o['fit'])}），按 medium 处理`);
    }

    out.push({ fullName, why, fit });
  }

  return { picks: out.slice(0, 6), repairs };
}

/**
 * 闸门：模型返回的每一条都必须在候选集内。
 * 这是「不编造」的结构性保证——它没有位置凭空写一个仓库名。
 */
export function validatePicks(picks: RecPick[], allowed: ReadonlySet<string>): {
  valid: RecPick[];
  rejected: string[];
} {
  const valid: RecPick[] = [];
  const rejected: string[] = [];
  for (const p of picks) {
    if (!allowed.has(p.fullName)) {
      rejected.push(p.fullName);
      continue;
    }
    if (valid.some((v) => v.fullName === p.fullName)) continue;
    valid.push(p);
  }
  return { valid, rejected };
}

export function recommendPrompt(taste: Taste, candidates: Candidate[]): string {
  const profile = [
    `关注话题：${taste.topics.slice(0, 10).map((t) => t.topic).join('、') || '（暂无）'}`,
    `常用语言：${taste.languages.slice(0, 5).map((l) => l.language).join('、') || '（暂无）'}`,
    `偏好形态：${taste.kinds.slice(0, 5).map((k) => k.kind).join('、') || '（暂无）'}`,
    `明确回避：${taste.avoid.topics.slice(0, 5).join('、') || '（无）'}`,
  ].join('\n');

  const list = candidates
    .map(
      (c, i) =>
        `${i + 1}. ${c.fullName} | ★${c.stars ?? '?'} | ${c.language ?? '未知语言'} | 话题:${c.topics.slice(0, 5).join(',') || '无'} | ${(c.description ?? '无描述').slice(0, 90)}`,
    )
    .join('\n');

  return `你是技术选型助手。根据下面这个人的口味画像，从候选列表里挑 4 个最值得他看的项目。

## 他的口味画像
${profile}

## 候选列表（只能从这里挑，不许出现列表外的仓库）
${list}

## 输出要求
- 严格输出 JSON，不要代码块标记，不要任何解释文字
- 格式：{"schemaVersion":"recommend/1","picks":[{"fullName":"owner/repo","why":"...","fit":"high"}]}
- picks 4 条，fullName 必须逐字来自候选列表
- why：30–80 字，说明「为什么推荐给他」，要扣住他的口味画像，禁止复述仓库描述，禁止出现数字（星数/比例都不要写）
- fit：high 表示高度契合，medium 表示值得一看`;
}
