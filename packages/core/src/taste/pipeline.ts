/**
 * 「懂我」的完整链路：
 *
 *   行为信号 → 口味画像（纯计算）→ 候选（GitHub 搜索 + 确定性打分）
 *            → 模型挑选与解释（受闸门约束）→ 展示 → 用户操作回流成新信号
 *
 * 模型不可用或输出不合规时，退化为「按匹配分取前 4 条」，
 * 并且明确标注这是规则排序而不是模型推荐——不假装。
 */
import type { Store } from '../db/store.ts';
import type { LlmProvider } from '../llm/provider.ts';
import { computeTaste, type Taste } from './profile.ts';
import {
  buildCandidates,
  recommendPrompt,
  salvagePicks,
  type Candidate,
  type RecPick,
} from './recommend.ts';
import { validateRecommend } from '../validate/contracts.ts';

export interface Recommendation extends RecPick {
  candidate: Candidate;
}

export interface RecommendResult {
  taste: Taste;
  /** 给模型看的候选集，也用于前端展示"基于什么搜出来的" */
  searched: string[];
  candidateCount: number;
  picks: Recommendation[];
  /** llm：模型挑的；rules：模型不可用，按匹配分取前几条 */
  source: 'llm' | 'rules';
  /**
   * 给用户看的说明：只放「会改变你看到的结论」的信息（比如为什么没有个性化解释）。
   * 内部修复细节一律走 repairs，不要出现在界面上。
   */
  notes: string[];
  /** 内部修复记录：裁剪、丢弃等，只进日志，不展示。 */
  repairs: string[];
}

export interface RecommendOptions {
  token?: string;
  llm?: LlmProvider | null;
  now?: Date;
  /** 测试注入 */
  candidates?: Candidate[];
}

/** 把话题/语言补齐到画像输入：判为「不建议」的仓库通常没被标星过，光看 stars 表拿不到话题。 */
export function repoMetaFor(store: Store): Map<string, { topics: string[]; language: string | null }> {
  return store.repoMetaMap();
}

export function buildTaste(store: Store, now?: Date): Taste {
  const meta = store.repoMetaMap();
  const stars = store.listStars(2000);

  // 话题来源优先用 stars（最新），缺失时回落到元信息缓存
  const withMeta = (fullName: string, topics: string[], language: string | null) => {
    const cached = meta.get(fullName);
    return {
      fullName,
      topics: topics.length > 0 ? topics : (cached?.topics ?? []),
      language: language ?? cached?.language ?? null,
    };
  };

  return computeTaste(
    {
      starred: stars.map((s) => withMeta(s.fullName, s.topics, s.language)),
      bookmarked: store.listBookmarks().map((b) => b.fullName),
      analyses: store.listAnalyses().map((a) => ({
        fullName: a.fullName,
        label: a.label,
        kind: a.kind,
        ...(meta.get(a.fullName)?.topics?.length ? { topics: meta.get(a.fullName)!.topics } : {}),
      })),
      interactions: store.interactionByRepo().map((it) => ({
        fullName: it.full_name,
        opens: it.opens,
        dismisses: it.dismisses,
        analyzed: it.analyzed,
        ...(meta.get(it.full_name)?.topics?.length ? { topics: meta.get(it.full_name)!.topics } : {}),
      })),
    },
    now,
  );
}

export async function recommend(store: Store, opts: RecommendOptions = {}): Promise<RecommendResult> {
  const taste = buildTaste(store, opts.now);
  const notes: string[] = [];

  if (taste.confidence === 'insufficient') {
    return {
      taste,
      searched: [],
      candidateCount: 0,
      picks: [],
      source: 'rules',
      notes: ['样本太少，先标星、收藏或解析几个仓库，画像才有意义'],
      repairs: [],
    };
  }

  const seen = new Set<string>([
    ...store.listStars(2000).map((s) => s.fullName),
    ...store.listBookmarks().map((b) => b.fullName),
    ...store.listAnalyses().map((a) => a.fullName),
    ...store.dismissedNames(),
  ]);

  const { candidates, searched } =
    opts.candidates !== undefined
      ? { candidates: opts.candidates, searched: taste.topics.slice(0, 5).map((t) => t.topic) }
      : await buildCandidates(taste, { token: opts.token, seen });

  if (candidates.length === 0) {
    return {
      taste,
      searched,
      candidateCount: 0,
      picks: [],
      source: 'rules',
      notes: ['按你的口味没有搜到新项目（可能都看过了，或 GitHub 搜索暂时不可用）'],
      repairs: [],
    };
  }

  const byName = new Map(candidates.map((c) => [c.fullName, c]));
  const rulePicks = (): Recommendation[] =>
    candidates.slice(0, 4).map((c) => ({
      fullName: c.fullName,
      why: `匹配你的偏好：${c.reasons.join('、')}`,
      fit: c.score >= 20 ? 'high' : 'medium',
      candidate: c,
    }));

  if (!opts.llm) {
    notes.push('未配置模型，所以这次没有个性化解释');
    return { taste, searched, candidateCount: candidates.length, picks: rulePicks(), source: 'rules', notes, repairs: [] };
  }

  let raw: unknown;
  try {
    const res = await opts.llm.complete({
      system: '你是技术选型助手，只输出 JSON。',
      user: recommendPrompt(taste, candidates),
    });
    raw = res.json;
  } catch (err) {
    notes.push('模型暂时不可用，所以这次没有个性化解释');
    return {
      taste, searched, candidateCount: candidates.length, picks: rulePicks(), source: 'rules', notes,
      repairs: [`模型调用失败：${(err as Error).message}`],
    };
  }

  // 先抢救：修得了的格式问题就地修（超长理由、非法枚举、候选外的条目），
  // 只有一条都救不回来才退回规则排序。
  // 修复细节只记内部日志：用户不需要知道「某条理由被裁了几个字」，
  // 那属于实现细节，展示出来只会让人怀疑内容被动过。
  const salvaged = salvagePicks(raw, new Set(byName.keys()));
  const repairs = [...salvaged.repairs];

  if (salvaged.picks.length === 0) {
    const issues = validateRecommend(raw);
    notes.push('这次未能生成个性化解释');
    repairs.push(issues.length > 0 ? `模型输出不合契约：${issues[0]}` : '模型没有挑出可用条目');
    return {
      taste, searched, candidateCount: candidates.length, picks: rulePicks(), source: 'rules', notes, repairs,
    };
  }

  // 抢救产物仍要过一遍契约：保证下发到前端的东西一定是合法的
  const issues = validateRecommend({ schemaVersion: 'recommend/1', picks: salvaged.picks });
  if (issues.length > 0) {
    notes.push('这次未能生成个性化解释');
    repairs.push(`修复后仍不合契约：${issues[0]}`);
    return {
      taste, searched, candidateCount: candidates.length, picks: rulePicks(), source: 'rules', notes, repairs,
    };
  }

  const picks: Recommendation[] = salvaged.picks.map((p) => ({ ...p, candidate: byName.get(p.fullName)! }));
  return { taste, searched, candidateCount: candidates.length, picks, source: 'llm', notes, repairs };
}
