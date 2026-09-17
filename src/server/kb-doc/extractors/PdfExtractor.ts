// src/server/kb-doc/extractors/PdfExtractor.ts
import { logger } from '../../common/index';
import type { IContentExtractor, ExtractResult } from './IContentExtractor';
import { PLAIN_TEXT_MAX_BYTES } from './PlainTextExtractor';

/**
 * PDF 逐页流式解析（pdfjs-dist legacy build；Node ≥20 必需）。
 * 产出 page_no + 文本；累计超 200MB 截断。
 */
export class PdfExtractor implements IContentExtractor {
  public readonly supportedExts = ['pdf'] as const;
  public readonly isFallback = false;

  public async extract(absPath: string): Promise<ExtractResult> {
    // 动态 import：只在需要时加载 pdfjs（冷启动预算 12.6）
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const raw: Buffer = await import('node:fs/promises').then((f) => f.readFile(absPath));
    const data = new Uint8Array(raw.buffer as ArrayBuffer, raw.byteOffset, raw.byteLength);
    const doc = await getDocument({ data, disableFontFace: true, useSystemFonts: true }).promise;

    const pages: string[] = [];
    let totalChars = 0;
    let truncated = false;

    for (let p = 1; p <= doc.numPages; p += 1) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const text = content.items
        .map((it) => ('str' in it ? it.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (text) {
        const remaining = PLAIN_TEXT_MAX_BYTES - totalChars;
        if (text.length > remaining) {
          pages.push(text.slice(0, remaining));
          truncated = true;
          totalChars = PLAIN_TEXT_MAX_BYTES;
          break;
        }
        pages.push(text);
        totalChars += text.length;
      }
      page.cleanup();
    }

    await doc.destroy();
    logger.debug({ path: absPath, pages: doc.numPages }, 'PDF 解析完成');
    return {
      text: pages.join('\n') + (truncated ? '\n…[已截断]' : ''),
      pageCount: doc.numPages,
      metadata: { extractor: 'Pdf' },
      truncated,
    };
  }
}