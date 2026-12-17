/**
 * 运行时配置。
 *
 * 优先级：数据库设置 > .env > 默认值。
 * 界面里改的东西落到 settings 表，**每次读取都实时生效**——否则改完 key 还要重启进程，
 * 那就失去了「设置页」的意义。
 *
 * 密钥不在这里解密/加密：本机单用户工具，明文存 SQLite 与明文存 .env 是同一安全级别，
 * 加一层假加密只会让人误以为更安全。真正的防线是「不要把它暴露到公网」。
 */
import { DeepSeekProvider } from './llm/deepseek.ts';
import { Store } from './db/store.ts';
import { DEFAULT_DB_PATH } from './config.ts';
import type { LlmProvider } from './llm/provider.ts';

export interface RuntimeConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  modelFast: string;
  githubToken: string;
  allowWrite: boolean;
}

type Origin = 'db' | 'env' | 'default';

export interface ConfigField {
  value: string;
  origin: Origin;
}

export interface ResolvedConfig extends RuntimeConfig {
  metricsEnabled: boolean;
  origins: Record<keyof RuntimeConfig, Origin>;
}

export function readConfig(): ResolvedConfig {
  const store = new Store(DEFAULT_DB_PATH);
  try {
    const db = store.allSettings();

    const resolve = (key: string, envName: string, fallback = ''): ConfigField => {
      if (db[key] !== undefined) return { value: db[key], origin: 'db' };
      const env = process.env[envName];
      if (env !== undefined && env !== '') return { value: env, origin: 'env' };
      return { value: fallback, origin: 'default' };
    };

    const apiKey = resolve('deepseek_api_key', 'DEEPSEEK_API_KEY');
    const baseUrl = resolve('deepseek_base_url', 'DEEPSEEK_BASE_URL', 'https://api.deepseek.com');
    const model = resolve('deepseek_model', 'DEEPSEEK_MODEL', 'deepseek-chat');
    const modelFastRaw = resolve('deepseek_model_fast', 'DEEPSEEK_MODEL_FAST');
    const githubToken = resolve('github_token', 'GITHUB_TOKEN');
    const allowWriteRaw = resolve('allow_write', 'GA_ALLOW_WRITE');

    return {
      metricsEnabled: db['metrics_disabled'] !== '1',
      apiKey: apiKey.value,
      baseUrl: baseUrl.value,
      model: model.value,
      modelFast: modelFastRaw.value || model.value,
      githubToken: githubToken.value,
      allowWrite: allowWriteRaw.value === '1',
      origins: {
        apiKey: apiKey.origin,
        baseUrl: baseUrl.origin,
        model: model.origin,
        modelFast: modelFastRaw.value ? modelFastRaw.origin : model.origin,
        githubToken: githubToken.origin,
        allowWrite: allowWriteRaw.origin,
      },
    };
  } finally {
    store.close();
  }
}

/**
 * 带用量记账的 provider。
 * 搜索和一句话优先用快模型；搜索超时后保留关键词结果。
 */
export function makeProvider(config: RuntimeConfig, task: string): LlmProvider | null {
  if (!config.apiKey) return null;

  const inner = new DeepSeekProvider({
    apiKey: config.apiKey,
    ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
    model: task === 'tagline' || task === 'search' ? config.modelFast : config.model,
    ...(task === 'search' ? { timeoutMs: 20_000 } : {}),
  });

  const record = (model: string | null, tokensIn: number, tokensOut: number) => {
    if (!tokensIn && !tokensOut) return;
    const store = new Store(DEFAULT_DB_PATH);
    try {
      store.recordUsage(task, model, tokensIn, tokensOut);
    } finally {
      store.close();
    }
  };

  return {
    id: inner.id,
    async complete(req) {
      const res = await inner.complete(req);
      record(res.model, res.tokensIn ?? 0, res.tokensOut ?? 0);
      return res;
    },
    async completeText(req) {
      const res = await inner.completeText!(req);
      record(res.model, res.tokensIn ?? 0, res.tokensOut ?? 0);
      return res;
    },
  };
}
