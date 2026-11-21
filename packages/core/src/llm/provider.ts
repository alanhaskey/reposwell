/**
 * LLM provider 抽象。core 不绑定任何厂商，换模型只换这一层。
 * complete() 必须返回**未经清洗的 JSON**——校验与修复由 pipeline 统一负责，
 * provider 不参与判断，避免"供应商各自实现一套容错"导致行为不可复现。
 */

export interface LlmRequest {
  system: string;
  user: string;
}

export interface LlmResponse {
  json: unknown;
  model: string;
  tokensIn?: number;
  tokensOut?: number;
}

export interface LlmProvider {
  readonly id: string;
  complete(req: LlmRequest): Promise<LlmResponse>;
}

export class LlmError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = 'LlmError';
    this.retryable = retryable;
  }
}

export function expectJsonObject(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // 模型偶尔仍会包 ```json 围栏，剥掉再试一次
    const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
    if (fenced?.[1]) return JSON.parse(fenced[1].trim());
    throw new LlmError('模型返回的不是合法 JSON', true);
  }
}
