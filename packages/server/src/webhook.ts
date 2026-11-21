/**
 * 通用 Webhook 投递。
 *
 * 刻意不做「钉钉/飞书/企业微信/Bark 各一套适配」：那会变成一堆需要维护的格式转换。
 * 一个 JSON 载荷 + 你自己的中转（或将来加适配器）更稳。失败只记录，绝不重试到阻塞调度。
 */
export interface WebhookPayload {
  event: 'trending_highlights';
  period: string;
  at: string;
  items: {
    kind: string;
    repo: string;
    rank: number;
    starsPeriod: number | null;
    tagline: string | null;
    url: string;
  }[];
}

export async function postWebhook(
  url: string,
  payload: WebhookPayload,
  timeoutMs = 8_000,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok ? { ok: true } : { ok: false, error: `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
