/**
 * 图片预取：把 README 里的远程图片转成 data URI。
 *
 * 为什么必须预取而不是让 Chrome 自己去加载：
 *   1. 生成时网络抖一下就会得到一张破图，而 PDF 一旦发出去就改不了
 *   2. 分享出去的 PDF 不该依赖外链——对方断网/图片被删就看不到了
 *
 * 限制条数与体积：README 里塞几十张大图的情况不少，全嵌进去 PDF 会大到无法分享。
 */
export interface PrefetchOptions {
  maxImages?: number;
  maxBytesPerImage?: number;
  timeoutMs?: number;
}

export async function prefetchImages(
  urls: readonly string[],
  opts: PrefetchOptions = {},
): Promise<{ map: Map<string, string>; warnings: string[] }> {
  const maxImages = opts.maxImages ?? 12;
  const maxBytes = opts.maxBytesPerImage ?? 1_500_000;
  const timeoutMs = opts.timeoutMs ?? 8_000;
  const warnings: string[] = [];
  const map = new Map<string, string>();

  const unique = [...new Set(urls)].filter((u) => /^https?:\/\//i.test(u)).slice(0, maxImages);
  if (unique.length === 0) return { map, warnings };

  const skipped = [...new Set(urls)].filter((u) => /^https?:\/\//i.test(u)).length - unique.length;
  if (skipped > 0) warnings.push(`图片过多，只嵌入了前 ${maxImages} 张（其余 ${skipped} 张已省略）`);

  await Promise.all(
    unique.map(async (url) => {
      try {
        const res = await fetch(url, {
          headers: { 'user-agent': 'github-assistant/0.1', accept: 'image/*' },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          warnings.push(`图片获取失败（HTTP ${res.status}）：${url}`);
          return;
        }
        const type = res.headers.get('content-type') ?? '';
        if (!type.startsWith('image/')) {
          warnings.push(`不是图片，已跳过：${url}`);
          return;
        }
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.byteLength > maxBytes) {
          warnings.push(`图片超过 ${Math.round(maxBytes / 1024)}KB 已省略：${url}`);
          return;
        }
        map.set(url, `data:${type};base64,${buf.toString('base64')}`);
      } catch (err) {
        warnings.push(`图片预取失败（${(err as Error).message}）：${url}`);
      }
    }),
  );

  return { map, warnings };
}
