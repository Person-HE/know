// src/server/kb-doc/extractors/MarkdownExtractor.ts
import { createReadStream } from 'node:fs';
import type { IContentExtractor, ExtractResult } from './IContentExtractor';
import { PLAIN_TEXT_MAX_BYTES } from './PlainTextExtractor';

/** Markdown 纯文本 + 结构（标题）提取 */
export class MarkdownExtractor implements IContentExtractor {
  public readonly supportedExts = ['md', 'markdown', 'mdown', 'mkd'] as const;
  public readonly isFallback = false;

  public async extract(absPath: string): Promise<ExtractResult> {
    const raw = await readAllCapped(absPath);
    const text = raw
      .replace(/\r\n/g, '\n')
      .replace(/^---\s*$/gm, '') // 移除 YAML front matter 分隔线
      .replace(/```[\s\S]*?```/g, (block) => `[代码块]\n${block}\n[/代码块]`) // 代码块标记保留
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return { text, metadata: { extractor: 'Markdown' } };
  }
}

function readAllCapped(absPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let truncated = false;
    const stream = createReadStream(absPath, { encoding: 'utf-8' });
    stream.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf-8');
      if (total + buf.length > PLAIN_TEXT_MAX_BYTES) {
        chunks.push(buf.subarray(0, PLAIN_TEXT_MAX_BYTES - total));
        truncated = true;
        stream.destroy();
        return;
      }
      chunks.push(buf);
      total += buf.length;
    });
    stream.on('close', () => resolve(Buffer.concat(chunks).toString() + (truncated ? '\n…[已截断]' : '')));
    stream.on('error', reject);
  });
}