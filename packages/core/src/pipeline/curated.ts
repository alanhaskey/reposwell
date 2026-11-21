/**
 * 精选话题与集合的取用层。
 *
 * 一天只抓一次 GitHub 页面：这类编辑精选内容变化极慢，
 * 每次进页面都去抓既浪费又容易被限流。
 */
import type { Store } from '../db/store.ts';
import {
  fetchCollections,
  fetchCollectionRepos,
  fetchCuratedTopics,
  type CollectionRepo,
  type CuratedEntry,
} from '../github/explore.ts';
import { ensureTaglines } from './tagline.ts';
import type { LlmProvider } from '../llm/provider.ts';

export const CURATED_TTL_MS = 24 * 60 * 60 * 1000;

export interface CuratedView {
  source: 'cache' | 'fresh';
  fetchedAt: string;
  items: CuratedEntry[];
  /** 你的标星仓库里出现最多的话题，与 GitHub 通用推荐并列展示。 */
  mine: { topic: string; count: number }[];
}

async function cached<T>(
  store: Store,
  kind: string,
  fetcher: () => Promise<T[]>,
): Promise<{ source: 'cache' | 'fresh'; fetchedAt: string; items: T[] }> {
  const hit = store.getCurated<T>(kind, CURATED_TTL_MS);
  if (hit) return { source: 'cache', fetchedAt: hit.fetchedAt, items: hit.items };

  const items = await fetcher();
  store.setCurated(kind, items);
  return { source: 'fresh', fetchedAt: new Date().toISOString(), items };
}

export async function getCuratedTopics(store: Store): Promise<CuratedView> {
  const res = await cached<CuratedEntry>(store, 'topics', fetchCuratedTopics);
  return { ...res, mine: store.topicFrequency(12) };
}

export async function getCollections(store: Store): Promise<{
  source: 'cache' | 'fresh';
  fetchedAt: string;
  items: CuratedEntry[];
}> {
  return cached<CuratedEntry>(store, 'collections', fetchCollections);
}

export interface CollectionDetail {
  slug: string;
  items: (CollectionRepo & { tagline: string | null })[];
  source: 'cache' | 'fresh';
}

export async function getCollection(
  store: Store,
  slug: string,
  opts: { taglineProvider?: LlmProvider | null } = {},
): Promise<CollectionDetail> {
  const res = await cached<CollectionRepo>(store, `collection:${slug}`, () => fetchCollectionRepos(slug));

  const taglines = await ensureTaglines(
    res.items.map((r) => ({ fullName: r.fullName, description: r.description, primaryLanguage: r.language })),
    { store, provider: opts.taglineProvider ?? null },
  );

  return {
    slug,
    source: res.source,
    items: res.items.map((r) => ({ ...r, tagline: taglines.get(r.fullName) ?? null })),
  };
}
