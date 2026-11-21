/** DeepSeek（OpenAI 兼容 /chat/completions）。 */
import { expectJsonObject, LlmError, type LlmProvider, type LlmRequest, type LlmResponse } from './provider.ts';

export interface DeepSeekOptions {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  temperature?: number;
  timeoutMs?: number;
}

export class DeepSeekProvider implements LlmProvider {
  readonly id = 'deepseek';
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly temperature: number;
  private readonly timeoutMs: number;
  private readonly opts: DeepSeekOptions;

  constructor(opts: DeepSeekOptions) {
    this.opts = opts;
    this.baseUrl = (opts.baseUrl ?? 'https://api.deepseek.com').replace(/\/+$/, '');
    this.model = opts.model ?? 'deepseek-chat';
    this.temperature = opts.temperature ?? 0.2;
    this.timeoutMs = opts.timeoutMs ?? 120_000;
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.opts.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          temperature: this.temperature,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: req.system },
            { role: 'user', content: req.user },
          ],
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new LlmError(`请求失败：${(err as Error).message}`, true);
    }

    if (res.status === 429 || res.status >= 500) {
      throw new LlmError(`模型服务不可用（HTTP ${res.status}）`, true);
    }
    if (!res.ok) {
      throw new LlmError(`模型服务返回 HTTP ${res.status}：${(await res.text()).slice(0, 300)}`, false);
    }

    const body = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
      model?: string;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = body.choices?.[0]?.message?.content;
    if (!text) throw new LlmError('模型返回空内容', true);

    return {
      json: expectJsonObject(text),
      model: body.model ?? this.model,
      ...(body.usage?.prompt_tokens !== undefined ? { tokensIn: body.usage.prompt_tokens } : {}),
      ...(body.usage?.completion_tokens !== undefined ? { tokensOut: body.usage.completion_tokens } : {}),
    };
  }
}
