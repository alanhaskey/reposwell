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
import { DeepSeekProvider, Store, DEFAULT_DB_PATH } from '@ga/core';
import type { LlmProvider } from '@ga/core';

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
      return { value: fallback, origin: fallback === '' ? 'default' : 'default' };
    };

    const apiKey = resolve('deepseek_api_key', 'DEEPSEEK_API_KEY');
    const baseUrl = resolve('deepseek_base_url', 'DEEPSEEK_BASE_URL', 'https://api.deepseek.com');
    const model = resolve('deepseek_model', 'DEEPSEEK_MODEL', 'deepseek-chat');
    const modelFastRaw = resolve('deepseek_model_fast', 'DEEPSEEK_MODEL_FAST');
    const githubToken = resolve('github_token', 'GITHUB_TOKEN');
    const allowWriteRaw = resolve('allow_write', 'GA_ALLOW_WRITE');

    return {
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

/** 密钥只回显首尾，绝不把完整值发到前端。 */
export function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length <= 10) return '…';
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

/**
 * 带用量记账的 provider。
 * task 用于统计归类（analysis / tagline / translate），不影响模型行为。
 */
export function makeProvider(config: RuntimeConfig, task: string): LlmProvider | null {
  if (!config.apiKey) return null;

  const inner = new DeepSeekProvider({
    apiKey: config.apiKey,
    ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
    model: task === 'tagline' ? config.modelFast : config.model,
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
