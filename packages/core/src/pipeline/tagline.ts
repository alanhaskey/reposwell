/**
 * 快照级中文定位（一句话）。
 *
 * 为什么单独做一层：Trending 一天冒出十几个新项目，对每个都跑完整解析既贵又慢
 * （完整解析 ~12k token，这里 ~800 token 覆盖一整批）。这一层只回答「它是什么、给谁用」，
 * 不做能力清单、不给判断——那些留给用户点进详情时按需生成。
 *
 * 缓存键是「描述 + 语言」的哈希：描述没变就不重复花 token，也不因为 star 数变化而失效。
 */
import { createHash } from 'node:crypto';
import type { LlmProvider } from '../llm/provider.ts';
import type { Store } from '../db/store.ts';
import { chunk, mapLimit } from '../util/concurrency.ts';

export interface TaglineItem {
  fullName: string;
  description: string | null;
  primaryLanguage: string | null;
}

const MAX_TAGLINE_CHARS = 34;
/** 单次调用处理的项目数。太小浪费请求，太大容易输出截断。 */
const CHUNK_SIZE = 12;
/** 同时进行的模型调用数上限。 */
const MAX_CONCURRENCY = 3;

export function taglineHash(item: Pick<TaglineItem, 'description' | 'primaryLanguage'>): string {
  return createHash('sha1')
    .update(`${item.description ?? ''}|${item.primaryLanguage ?? ''}`)
    .digest('hex')
    .slice(0, 16);
}

const SYSTEM = `你把 GitHub 项目的英文描述压缩成一句中文定位，供中文开发者快速扫读。

规则：
1. 每句不超过 28 个汉字，只回答「是什么 + 给谁用」。
2. 禁止营销词：强大的、优秀的、一站式、致力于、旨在、高效便捷、颠覆。
3. 不要复述 star 数、不要评价好坏、不要加句号。
4. 描述信息不足时，就写「<语言> 项目，描述未说明用途」，不要编造。
5. 只返回 JSON：{"items":[{"id":"<原样返回>","tagline":"<中文一句话>"}]}`;

function buildUser(items: readonly TaglineItem[]): string {
  const payload = items.map((it) => ({
    id: it.fullName,
    name: it.fullName,
    description: it.description ?? '',
    language: it.primaryLanguage ?? '',
  }));
  return `以下是 ${payload.length} 个项目，逐条给出中文定位：\n${JSON.stringify(payload, null, 1)}`;
}

export interface TaglineDeps {
  store: Store;
  provider: LlmProvider | null;
}

/**
 * 返回 fullName → 中文一句话。缺模型时返回已缓存的部分，缺的不编造。
 * 任何模型/解析失败都退化为「返回已有缓存」，不影响榜单展示。
 */
export async function ensureTaglines(
  items: readonly TaglineItem[],
  deps: TaglineDeps,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const missing: TaglineItem[] = [];

  for (const item of items) {
    const cached = deps.store.getTagline(item.fullName, taglineHash(item));
    if (cached) result.set(item.fullName, cached);
    else missing.push(item);
  }

  if (missing.length === 0 || !deps.provider) return result;

  // 小批量一次调用最省；大批量切成若干块并行，靠并发换延迟
  const groups = missing.length <= CHUNK_SIZE ? [missing] : chunk(missing, CHUNK_SIZE);

  await mapLimit(groups, MAX_CONCURRENCY, async (group) => {
    try {
      const res = await deps.provider!.complete({ system: SYSTEM, user: buildUser(group) });
      const parsed = res.json as { items?: { id?: unknown; tagline?: unknown }[] };
      const wanted = new Map(group.map((g) => [g.fullName, g]));

      for (const entry of parsed.items ?? []) {
        const id = typeof entry.id === 'string' ? entry.id : null;
        const text = typeof entry.tagline === 'string' ? entry.tagline.trim() : null;
        if (!id || !text) continue;
        const source = wanted.get(id);
        if (!source) continue;
        if (text.length > MAX_TAGLINE_CHARS) continue;
        result.set(id, text);
        deps.store.putTagline(id, taglineHash(source), text, res.model ?? null);
      }
    } catch {
      // 单块失败不影响其他块；一句话定位是增强项，不该拖垮榜单
    }
  });

  return result;
}
