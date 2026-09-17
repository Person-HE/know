// src/server/kb-doc/extractors/ImageExtractor.ts
import type { IContentExtractor, ExtractResult } from './IContentExtractor';

/**
 * 图片元数据（sharp）。OCR（tesseract.js chi_sim+eng）异步挂起：
 * 解析返回后由调用方检查 ocrApplied；OCR 结果经回调回写 metadata。
 */
export class ImageExtractor implements IContentExtractor {
  public readonly supportedExts = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'avif'] as const;
  public readonly isFallback = false;

  public async extract(absPath: string): Promise<ExtractResult> {
    const sharp = (await import('sharp')).default;
    const info = await sharp(absPath).metadata();
    const exif = info.exif as unknown as { Make?: string; Model?: string; DateTime?: string } | undefined;
    return {
      text: null,
      width: info.width ?? null,
      height: info.height ?? null,
      metadata: {
        extractor: 'Image',
        exif: exif
          ? { make: exif.Make, model: exif.Model, dateTime: exif.DateTime }
          : undefined,
      },
    };
  }
}