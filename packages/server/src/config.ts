// Web 与 MCP 共用配置优先级、模型选取和用量统计。
export { readConfig, makeProvider, type RuntimeConfig, type ConfigField, type ResolvedConfig } from '@ga/core';

/** 密钥只回显首尾，绝不把完整值发到前端。 */
export function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length <= 10) return '…';
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}
