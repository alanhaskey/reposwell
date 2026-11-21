/**
 * 编排入口。决策顺序刻意如此：
 *
 *   profile 先成 → 再判断要不要解析
 *
 * 这样即使 LLM 挂了、或用户选择跳过，也总能立刻给出一个可用视图。
 * 反过来（先解析再兜底）会让"没有结论"变成空白页，违反降级矩阵。
 */
import { GhClient } from '../github/client.ts';
import { resolveTarget } from '../github/resolve.ts';
import { Store } from '../db/store.ts';
import { buildProfile, type ProfileBuildResult } from './profile.ts';
import { analyze } from './analyze.ts';
import { PROMPT_VERSION } from '../validate/contracts.ts';
import { DEFAULT_DB_PATH, DEFAULT_FETCH_TTL_MS } from '../config.ts';
import type { LlmProvider } from '../llm/provider.ts';
import type { Profile, RepoView } from '../types/domain.ts';

/** 管线阶段。前端用它显示真实进度，而不是靠定时器假装。 */
export type RunStage = 'resolve' | 'fetch' | 'profile' | 'skip' | 'cache' | 'analyze' | 'done';

export interface RunOptions {
  dbPath?: string;
  token?: string | undefined;
  llm?: LlmProvider | null;
  /** 需要 profile 才能构造的 provider（如离线 mock）。优先于 llm。 */
  llmFactory?: (profile: Profile) => LlmProvider | null;
  /** 忽略中文 README 跳过规则，强制解析。 */
  force?: boolean;
  /** 跳过缓存，强制重新解析。 */
  noCache?: boolean;
  /** 抓取结果缓存有效期；0 表示不缓存。默认 30 分钟。 */
  fetchTtlMs?: number;
  now?: number;
  /** 阶段回调。任何阶段抛错都不应影响主流程。 */
  onStage?: (stage: RunStage) => void;
}

export async function run(input: string, opts: RunOptions = {}): Promise<RepoView> {
  const emit = (stage: RunStage) => {
    try {
      opts.onStage?.(stage);
    } catch {
      // 观察者出错不能拖垮解析本身
    }
  };

  emit('resolve');
  const target = resolveTarget(input);
  const client = new GhClient({ token: opts.token });
  const store = new Store(opts.dbPath ?? DEFAULT_DB_PATH);

  const ttlMs = opts.fetchTtlMs ?? DEFAULT_FETCH_TTL_MS;

  try {
    // 先查整份抓取缓存。命中时一次 GitHub 请求都不发——这是把重复浏览的成本清零的关键，
    // 也是日后批量抓 Trending 时不被配额卡死的必要条件。
    const wantedName = `${target.owner}/${target.name}`;
    const knownId = store.repoIdByName(wantedName);
    const cached = knownId !== null && !opts.noCache ? store.getFetchCache(knownId, ttlMs) : null;

    let built: ProfileBuildResult;
    let repoId: number;

    if (cached) {
      emit('cache');
      built = cached.payload as ProfileBuildResult;
      repoId = knownId as number;
    } else {
      emit('fetch');
      built = await buildProfile(client, target);
      repoId = store.touchRepo(built.profile);
      if (!opts.noCache) store.putFetchCache(repoId, built.profile.subject.headSha, built);
    }

    emit('profile');
    const notes = [...built.notes];
    const profile = built.profile;

    // 星标增速依赖历史快照，必须在上一次快照被覆盖前算好
    const prior = store.priorSnapshot(repoId, 30);
    if (prior) {
      const days = (Date.now() - Date.parse(prior.takenAt)) / 86_400_000;
      const rate = Number(((profile.health.stars - prior.stars) / days).toFixed(2));
      profile.health.starsPerDay30 = Number.isFinite(rate) ? rate : null;
    }
    store.recordSnapshot(repoId, profile.health.stars);

    if (built.readme) {
      store.saveReadme(
        repoId,
        built.readme.path,
        profile.subject.readmeBlobSha ?? `${built.readme.path}:${built.readme.text.length}`,
        built.readme.lang,
        profile.quality.readmeBytes,
      );
    }

    // 展示用 README 优先中文版：用户要的是"看得懂"，而分析用英文原文（信息更全）。
    const displayReadme = built.zhReadme
      ? { path: built.zhReadme.path, text: built.zhReadme.text, lang: 'zh' as const }
      : built.readme;
    const base = { profile, readme: displayReadme, notes };

    // 自带中文 README → 默认不解析。用户要的是"看得懂"，不是"多一份摘要"。
    if (profile.quality.readmeLang === 'zh' && !opts.force) {
      emit('done');
      return { ...base, brief: null, skipReason: 'zh_readme' };
    }

    const provider = opts.llmFactory ? opts.llmFactory(profile) : (opts.llm ?? null);
    if (!provider) {
      emit('done');
      return { ...base, brief: null, skipReason: 'no_llm' };
    }

    if (!opts.noCache) {
      const reused = store.findReusableBrief(
        repoId,
        profile.subject.headSha,
        profile.subject.readmeBlobSha,
        PROMPT_VERSION,
      );
      if (reused) {
        const brief = structuredClone(reused.brief);
        brief.provenance.cacheHit = true;
        brief.provenance.cacheKey = reused.cacheKey;
        emit('cache');
        emit('done');
        return { ...base, brief, skipReason: null };
      }
    }

    if (!built.readme) {
      // 没有 README 也要正常收尾：漏发 done 会让前端把「正常返回」误判成「连接中断」
      emit('done');
      return { ...base, brief: null, skipReason: null };
    }

    emit('analyze');
    const outcome = await analyze(profile, built.readme, {
      provider,
      client,
      target,
      manifestCandidates: built.manifestCandidates,
    });

    notes.push(...outcome.issues);

    if (outcome.brief) {
      store.saveBrief(repoId, profile.subject.headSha, outcome.brief, profile.subject.readmeBlobSha, PROMPT_VERSION);
    }

    emit('done');
    return { ...base, brief: outcome.brief, skipReason: null };
  } finally {
    store.close();
  }
}
