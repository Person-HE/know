// src/server/kb-doc/extractors/ExtractorRegistry.ts
import type { IContentExtractor } from './IContentExtractor';
import { PdfExtractor } from './PdfExtractor';
import { DocxExtractor } from './DocxExtractor';
import { MarkdownExtractor } from './MarkdownExtractor';
import { PlainTextExtractor } from './PlainTextExtractor';
import { ImageExtractor } from './ImageExtractor';
import { VideoExtractor } from './VideoExtractor';
import { BinaryExtractor } from './BinaryExtractor';

/**
 * 扩展名 → 提取器注册与分发。新增格式：注册映射 ≤2 行。
 * 顺序敏感：后注册的取得同名扩展名优先级；兜底提取器永远最后。
 */
export class ExtractorRegistry {
  private readonly map = new Map<string, IContentExtractor>();
  private fallback: IContentExtractor | null = null;

  public constructor(extractors: readonly IContentExtractor[] = []) {
    for (const ex of extractors) this.register(ex);
  }

  public register(extractor: IContentExtractor): void {
    if (extractor.isFallback) {
      this.fallback = extractor;
      return;
    }
    for (const ext of extractor.supportedExts) {
      this.map.set(ext.toLowerCase(), extractor);
    }
  }

  /** 分发：目录/空扩展名一律兜底 */
  public get(ext: string | null | undefined): IContentExtractor {
    if (ext) {
      const hit = this.map.get(ext.toLowerCase());
      if (hit) return hit;
    }
    if (!this.fallback) {
      throw new Error('ExtractorRegistry: fallback extractor not registered');
    }
    return this.fallback;
  }

  public has(ext: string): boolean {
    return this.map.has(ext.toLowerCase());
  }
}

/** 默认注册表（8 实现；模块内单一实例） */
export function buildDefaultRegistry(): ExtractorRegistry {
  const registry = new ExtractorRegistry();
  registry.register(new PdfExtractor());
  registry.register(new DocxExtractor());
  registry.register(new MarkdownExtractor());
  registry.register(new PlainTextExtractor());
  registry.register(new ImageExtractor());
  registry.register(new VideoExtractor());
  registry.register(new BinaryExtractor());
  return registry;
}