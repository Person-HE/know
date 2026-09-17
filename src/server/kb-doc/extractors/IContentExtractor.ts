// src/server/kb-doc/extractors/IContentExtractor.ts
import type { DocumentMetadata } from '../models/Document';

/** 解析结果（v2.0：解析成功与否由 Service 判定，binary 兜底不算失败） */
export interface ExtractResult {
  /** 提取的纯文本；不产出文本的提取器返回 null */
  text: string | null;
  pageCount?: number | null;
  durationMs?: number | null;
  width?: number | null;
  height?: number | null;
  /** 附加结构化元数据（EXIF/编码/OCR/解析器标记） */
  metadata: DocumentMetadata;
  /** 是否发生截断（超出 200MB 上限） */
  truncated?: boolean;
}

/** 内容解析策略接口（Strategy 抽象） */
export interface IContentExtractor {
  /** 支持的扩展名（小写无点），'' = 兜底 */
  readonly supportedExts: readonly string[];
  /** 是否兜底提取器（任何未识别扩展名） */
  readonly isFallback: boolean;
  /** 执行解析；失败抛 ExternalFailureError(KBF001)，由调用方记录 parse_error_code */
  extract(absPath: string): Promise<ExtractResult>;
}