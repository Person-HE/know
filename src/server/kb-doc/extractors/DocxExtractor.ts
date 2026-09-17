// src/server/kb-doc/extractors/DocxExtractor.ts
import type { IContentExtractor, ExtractResult } from './IContentExtractor';
import { PLAIN_TEXT_MAX_BYTES } from './PlainTextExtractor';

/**
 * Word 解析（mammoth → HTML → sanitize-html 白名单净化）。
 * 产出净化的 HTML（预览 as=html 用）与纯文本（parsed_text 用）。
 */
export class DocxExtractor implements IContentExtractor {
  public readonly supportedExts = ['docx', 'doc'] as const;
  public readonly isFallback = false;

  public async extract(absPath: string): Promise<ExtractResult> {
    const mammoth = await import('mammoth');
    const result = await mammoth.convertToHtml({ path: absPath });
    let html = (result as unknown as { value: string }).value;
    if (html.length > PLAIN_TEXT_MAX_BYTES) {
      html = html.slice(0, PLAIN_TEXT_MAX_BYTES);
    }
    // 白名单净化：禁止 script/iframe/事件属性；图片仅保留 data-src 占位（原图经 content 端点提供）
    const sanitizeHtml = (await import('sanitize-html')).default;
    const safeHtml = sanitizeHtml(html, {
      allowedTags: [
        'p', 'br', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'ul', 'ol', 'li',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'a', 'img', 'blockquote', 'code', 'pre',
      ],
      allowedAttributes: {
        a: ['href', 'title'],
        img: ['src', 'alt', 'title'],
        td: ['colspan', 'rowspan'],
        th: ['colspan', 'rowspan'],
      },
      allowedSchemes: ['http', 'https', 'mailto'],
      transformTags: {
        img: (_tagName, attribs) => ({ tagName: 'img', attribs: { src: '/__placeholder__', ...attribs } }),
      },
    });
    const text = stripHtml(safeHtml);
    return {
      text: text.length > 0 ? text : null,
      pageCount: null,
      metadata: { extractor: 'Docx' },
      truncated: (result as unknown as { value: string }).value.length > PLAIN_TEXT_MAX_BYTES,
    };
  }
}

function stripHtml(html: string): string {
  return html
    .replace(/<img[^>]*>/gi, ' [图片] ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}