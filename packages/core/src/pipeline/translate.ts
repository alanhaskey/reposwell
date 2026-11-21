/**
 * README 全文翻译（英文 → 中文）。
 *
 * 两个关键决定：
 *   1. **分段翻译**：一份 30KB 的 README 直接丢给模型容易截断/漏段，按块并行既稳又快。
 *   2. **代码块不送模型**：命令、路径、代码翻了就废了。围栏代码块整块跳过，只翻译散文部分。
 *
 * 结果按 README blob sha 缓存：内容没变就不重复花钱。
 */
import type { LlmProvider } from '../llm/provider.ts';
import { termMapPrompt } from '../rules/chinese.ts';
import { mapLimit } from '../util/concurrency.ts';

export const TRANSLATE_PROMPT_VERSION = 'readme-zh-v1.0.0';

/** 单块上限。太大容易输出截断，太小会把一段话切碎。 */
const CHUNK_CHARS = 2_400;
const MAX_CONCURRENCY = 3;

const SYSTEM = `你把技术文档的 markdown 片段翻译成简体中文。

硬规则：
1. 完整保留 markdown 语法：标题 #、列表 -、粗体 **、链接 [文字](url)、引用 >、分隔线 ---、表格。
2. 以下内容保持原样，绝不翻译：代码块内容、行内代码 \`...\`、命令、URL、文件路径、包名、环境变量、专有名词。
3. 链接只翻译方括号里的文字，圆括号里的地址不动。
4. 全中文，术语按映射本地化：${termMapPrompt()}
   通用缩写与专有名词保留（API、CLI、SDK、MIT、GitHub、macOS、TypeScript 等）。
5. 只输出译文正文，不要加「以下是译文」这类前缀，不要用 markdown 围栏包裹整段输出。
6. 原文里的空行与段落结构要保留。`;

interface Chunk {
  text: string;
  /** false = 代码块等原样保留的内容 */
  translate: boolean;
}

/** 按空行分块，同时保证围栏代码块整块不拆。 */
export function splitMarkdownChunks(markdown: string, maxChars = CHUNK_CHARS): Chunk[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const chunks: Chunk[] = [];
  let buffer: string[] = [];
  let bufferChars = 0;
  let inFence = false;
  let fence: string[] = [];

  const flush = () => {
    if (buffer.length === 0) return;
    chunks.push({ text: buffer.join('\n'), translate: true });
    buffer = [];
    bufferChars = 0;
  };

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      if (!inFence) {
        flush();
        inFence = true;
        fence = [line];
      } else {
        fence.push(line);
        inFence = false;
        chunks.push({ text: fence.join('\n'), translate: false });
        fence = [];
      }
      continue;
    }

    if (inFence) {
      fence.push(line);
      continue;
    }

    buffer.push(line);
    bufferChars += line.length + 1;
    if (bufferChars >= maxChars) flush();
  }

  if (inFence) chunks.push({ text: fence.join('\n'), translate: false });
  flush();
  return chunks;
}

export interface TranslateResult {
  text: string;
  chunks: number;
  translatedChunks: number;
  model: string | null;
  failedChunks: number;
}

export async function translateMarkdown(
  markdown: string,
  provider: LlmProvider,
): Promise<TranslateResult> {
  const chunks = splitMarkdownChunks(markdown);
  const targets = chunks.filter((c) => c.translate);
  let model: string | null = null;
  let failedChunks = 0;

  const results = await mapLimit(targets, MAX_CONCURRENCY, async (chunk) => {
    try {
      // 优先用纯文本模式：翻译不该被 JSON 转义包一层
      if (provider.completeText) {
        const res = await provider.completeText({ system: SYSTEM, user: chunk.text });
        model = res.model;
        if (!res.text) throw new Error('返回为空');
        return res.text;
      }
      const res = await provider.complete({ system: SYSTEM, user: chunk.text });
      const text = typeof res.json === 'string' ? res.json : null;
      model = res.model;
      if (!text) throw new Error('返回不是文本');
      return text;
    } catch {
      failedChunks++;
      // 单块失败保留英文原文：整篇翻译失败比部分留英文更糟
      return chunk.text;
    }
  });

  let cursor = 0;
  const parts = chunks.map((c) => (c.translate ? results[cursor++] ?? c.text : c.text));

  return {
    text: parts.join('\n'),
    chunks: chunks.length,
    translatedChunks: targets.length,
    model,
    failedChunks,
  };
}
