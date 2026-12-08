/**
 * 口味画像：**纯计算**，零模型调用。
 *
 * 这层的价值不在算法多聪明，在于每一条偏好都能追溯到具体证据。
 * 如果让模型「总结一下我的喜好」，得到的东西无法证伪，也没法解释为什么推荐这个。
 *
 * 信号权重按「用户主动程度」排：
 *   标星 / 收藏（明确表态，+3） > 解析后判为值得用（+2）> 反复打开（+0.3/次，封顶 1.5）
 *   判为不建议（-3）、主动跳过推荐（-2）是负信号。
 */

export interface TasteInput {
  starred: { fullName: string; topics: string[]; language: string | null }[];
  bookmarked: string[];
  analyses: { fullName: string; label: string; kind: string | null; topics?: string[] }[];
  interactions: {
    fullName: string;
    opens: number;
    dismisses: number;
    analyzed: number;
    topics?: string[];
  }[];
}

export interface TopicAxis {
  topic: string;
  score: number;
  repos: number;
}

export interface LanguageAxis {
  language: string;
  score: number;
  repos: number;
}

export interface KindAxis {
  kind: string;
  score: number;
  repos: number;
}

export interface Taste {
  schemaVersion: 'taste/1';
  generatedAt: string;
  confidence: 'insufficient' | 'low' | 'ok';
  sample: { starred: number; bookmarked: number; analyzed: number; opened: number; dismissed: number };
  topics: TopicAxis[];
  languages: LanguageAxis[];
  kinds: KindAxis[];
  avoid: { topics: string[]; note: string | null };
}

const W = {
  starred: 3,
  bookmarked: 3,
  worth: 2,
  watch: 0.5,
  skip: -3,
  analyzed: 1,
  openEach: 0.3,
  openCap: 1.5,
  dismissed: -2,
};

interface AxisAcc {
  score: number;
  repos: Set<string>;
}

export function computeTaste(input: TasteInput, now = new Date()): Taste {
  const affinity = new Map<string, number>();
  const topicByRepo = new Map<string, string[]>();
  const langByRepo = new Map<string, string | null>();
  const kindByRepo = new Map<string, string>();

  const add = (repo: string, delta: number) => affinity.set(repo, (affinity.get(repo) ?? 0) + delta);

  for (const s of input.starred) {
    add(s.fullName, W.starred);
    topicByRepo.set(s.fullName, s.topics);
    langByRepo.set(s.fullName, s.language);
  }

  for (const name of input.bookmarked) {
    add(name, W.bookmarked);
  }

  for (const a of input.analyses) {
    if (a.label === 'worth') add(a.fullName, W.worth);
    else if (a.label === 'watch') add(a.fullName, W.watch);
    else if (a.label === 'skip') add(a.fullName, W.skip);
    if (a.kind) kindByRepo.set(a.fullName, a.kind);
    if (a.topics?.length && !topicByRepo.has(a.fullName)) topicByRepo.set(a.fullName, a.topics);
  }

  let opened = 0;
  let dismissed = 0;
  for (const it of input.interactions) {
    opened += it.opens;
    dismissed += it.dismisses;
    if (it.topics?.length && !topicByRepo.has(it.fullName)) topicByRepo.set(it.fullName, it.topics);
    if (it.opens > 0) add(it.fullName, Math.min(it.opens * W.openEach, W.openCap));
    if (it.analyzed > 0) add(it.fullName, W.analyzed);
    if (it.dismisses > 0) add(it.fullName, it.dismisses * W.dismissed);
  }

  const topicScore = new Map<string, AxisAcc>();
  const langScore = new Map<string, AxisAcc>();
  const kindScore = new Map<string, AxisAcc>();

  const bump = (map: Map<string, AxisAcc>, key: string, weight: number, repo: string) => {
    const cur = map.get(key) ?? { score: 0, repos: new Set<string>() };
    cur.score += weight;
    cur.repos.add(repo);
    map.set(key, cur);
  };

  for (const [repo, weight] of affinity) {
    if (weight <= 0) continue;
    for (const t of topicByRepo.get(repo) ?? []) bump(topicScore, t, weight, repo);
    const lang = langByRepo.get(repo);
    if (lang) bump(langScore, lang, weight, repo);
    const kind = kindByRepo.get(repo);
    if (kind) bump(kindScore, kind, weight, repo);
  }

  // 负向话题：来自被判「不建议」或主动跳过的仓库
  const negative = new Map<string, number>();
  for (const [repo, weight] of affinity) {
    if (weight >= 0) continue;
    for (const t of topicByRepo.get(repo) ?? []) {
      negative.set(t, (negative.get(t) ?? 0) + Math.abs(weight));
    }
  }

  const axis = (map: Map<string, AxisAcc>, cap: number): { key: string; score: number; repos: number }[] =>
    [...map.entries()]
      .map(([key, v]) => ({ key, score: Math.round(v.score * 10) / 10, repos: v.repos.size }))
      .sort((a, b) => b.score - a.score || b.repos - a.repos)
      .slice(0, cap);

  const positiveRepos = [...affinity.values()].filter((v) => v > 0).length;
  const confidence: Taste['confidence'] = positiveRepos >= 10 ? 'ok' : positiveRepos >= 4 ? 'low' : 'insufficient';

  return {
    schemaVersion: 'taste/1',
    generatedAt: now.toISOString(),
    confidence,
    sample: {
      starred: input.starred.length,
      bookmarked: input.bookmarked.length,
      analyzed: input.analyses.length,
      opened,
      dismissed,
    },
    topics: axis(topicScore, 20).map((a) => ({ topic: a.key, score: a.score, repos: a.repos })),
    languages: axis(langScore, 10).map((a) => ({ language: a.key, score: a.score, repos: a.repos })),
    kinds: axis(kindScore, 8).map((a) => ({ kind: a.key, score: a.score, repos: a.repos })),
    avoid: {
      topics: [...negative.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([t]) => t),
      note: negative.size > 0 ? '来自你判为「不建议」或主动跳过的项目' : null,
    },
  };
}

/** 写给模型看的紧凑画像，控制 token。 */
export function tastePrompt(taste: Taste): string {
  const topics = taste.topics.slice(0, 10).map((t) => `${t.topic}(${t.repos})`).join('、') || '（暂无）';
  const langs = taste.languages.slice(0, 5).map((l) => `${l.language}(${l.repos})`).join('、') || '（暂无）';
  const kinds = taste.kinds.slice(0, 5).map((k) => `${k.kind}(${k.repos})`).join('、') || '（暂无）';
  const avoid = taste.avoid.topics.slice(0, 5).join('、') || '（无）';
  return [
    `关注话题：${topics}`,
    `常用语言：${langs}`,
    `偏好的项目形态：${kinds}`,
    `明确回避：${avoid}`,
    `样本量：标星 ${taste.sample.starred}、收藏 ${taste.sample.bookmarked}、解析 ${taste.sample.analyzed}；置信度 ${taste.confidence}`,
  ].join('\n');
}
