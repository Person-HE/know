// src/server/kb-doc/extractors/BinaryExtractor.ts
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import type { IContentExtractor, ExtractResult } from './IContentExtractor';

/**
 * 兜底提取器（US-01 AC4）：不产出文本，只出 hash + 原因标记。
 * v2.0 决策：parse_status 仍为 'indexed'（不支持 ≠ 错误），
 * 提示文案由 PreviewService 经 mimeTypes.UNSUPPORTED_MESSAGE 提供。
 */
export class BinaryExtractor implements IContentExtractor {
  public readonly supportedExts: readonly string[] = [];
  public readonly isFallback = true;

  public async extract(absPath: string): Promise<ExtractResult> {
    const sha256 = await sha256File(absPath);
    return {
      text: null,
      metadata: { extractor: 'Binary', unsupportedReason: 'unsupported-format' },
    };
  }
}

export function sha256File(absPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(absPath);
    stream.on('data', (chunk) => hash.update(chunk as Buffer));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}