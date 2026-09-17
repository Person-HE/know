// src/server/kb-doc/dto/DocumentDto.ts
import type { Document } from '../models/Document';
import type { DocumentListRow } from '../repositories/DocumentRepository';
import type { ScanResult } from '../types';
import { toIsoString } from '../../common/utils/date';

/** 文档对外传输对象（正文与 metadata 不随列表返回） */
export interface DocumentDto {
  id: string;
  kbId: number;
  relPath: string;
  name: string;
  ext: string;
  docType: 'file' | 'dir';
  sizeBytes: number;
  mtimeMs: number;
  parseStatus: DocumentDtoStatus;
  hasParsedText: boolean;
  pageCount: number | null;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  parseErrorCode: string | null;
  indexedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 从领域类型投影：避免 dto 依赖 types（双向契约解耦） */
export type DocumentDtoStatus = 'pending' | 'parsing' | 'indexed' | 'failed';

/** 详情/检索视图扩展（join meta 后，全可空） */
export interface ResolvedDocumentDto extends DocumentDto {
  title: string | null;
  summary: string | null;
  keywords: string[] | null;
  tags: string[] | null;
}

export function toDocumentDto(m: Document): DocumentDto {
  return {
    id: m.id,
    kbId: m.kbId,
    relPath: m.relPath,
    name: m.name,
    ext: m.ext,
    docType: m.docType,
    sizeBytes: Number(m.sizeBytes),
    mtimeMs: Number(m.mtimeMs),
    parseStatus: m.status,
    hasParsedText: m.parsedText !== null && m.parsedText.length > 0,
    pageCount: m.pageCount,
    durationMs: m.durationMs,
    width: m.width,
    height: m.height,
    parseErrorCode: m.parseErrorCode,
    indexedAt: toIsoString(m.indexedAt),
    createdAt: toIsoString(m.createdAt) ?? '',
    updatedAt: toIsoString(m.updatedAt) ?? '',
  };
}

/** 解析 meta 列值：keywords/tags 为 JSON 数组字符串 → string[] */
function parseListValue(v: string | null | undefined): string[] | null {
  if (!v) return null;
  try {
    const parsed = JSON.parse(v) as unknown;
    if (Array.isArray(parsed) && parsed.every((x) => typeof x === 'string')) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function toResolvedDocumentDto(
  base: DocumentDto,
  meta: { title?: string | null; summary?: string | null; keywords?: string | null; tags?: string | null },
): ResolvedDocumentDto {
  return {
    ...base,
    title: parseScalarValue(meta.title),
    summary: parseScalarValue(meta.summary),
    keywords: parseListValue(meta.keywords),
    tags: parseListValue(meta.tags),
  };
}

/** 解析标量 meta 列值：存库为 JSON 串（如 '"A 文档"'）；历史裸串兼容返回原值 */
function parseScalarValue(v: string | null | undefined): string | null {
  if (!v) return null;
  try {
    const parsed = JSON.parse(v) as unknown;
    if (typeof parsed === 'string') return parsed;
    if (parsed === null) return null;
  } catch {
    // 非 JSON（历史裸串）→ 原值
  }
  return v;
}

export function toResolvedFromRow(row: DocumentListRow): ResolvedDocumentDto {
  return toResolvedDocumentDto(toDocumentDto(row.row), {
    title: row.metaTitle,
    summary: row.metaSummary,
    keywords: row.metaKeywords,
    tags: row.metaTags,
  });
}

/** 文件树节点（递归） */
export interface TreeNodeDto {
  name: string;
  relPath: string;
  type: 'dir' | 'file';
  /** 目录节点也关联 dir 行（v2.0 目录入库） */
  docId: string | null;
  parseStatus: DocumentDtoStatus | null;
  /** 文件=自身字节；目录=子树累加 */
  fileSize: number | null;
  children: TreeNodeDto[];
}

/** 预览类型（US-01 四条 AC 的直接映射） */
export type PreviewType = 'pdf' | 'docx' | 'markdown' | 'text' | 'image' | 'video' | 'binary';

interface PreviewBase {
  docId: string;
  fileName: string;
  fileSize: number;
}

export interface PdfPreviewDto extends PreviewBase {
  previewType: 'pdf';
  contentUrl: string;
  pageCount: number;
}
export interface DocxPreviewDto extends PreviewBase {
  previewType: 'docx';
  contentUrl: string;
  pageCount: number | null;
}
export interface MarkdownPreviewDto extends PreviewBase {
  previewType: 'markdown';
  contentUrl: string;
}
export interface TextPreviewDto extends PreviewBase {
  previewType: 'text';
  contentUrl: string;
  encoding: string;
  truncated: boolean;
}
export interface ImagePreviewDto extends PreviewBase {
  previewType: 'image';
  contentUrl: string;
  width: number;
  height: number;
  ocrApplied: boolean;
}
export interface VideoPreviewDto extends PreviewBase {
  previewType: 'video';
  contentUrl: string;
  durationMs: number;
  width: number | null;
  height: number | null;
  codec: string | null;
  thumbnailUrl: string | null;
}
export interface BinaryPreviewDto extends PreviewBase {
  previewType: 'binary';
  message: string;
  sha256: string;
}

export type PreviewDto =
  | PdfPreviewDto
  | DocxPreviewDto
  | MarkdownPreviewDto
  | TextPreviewDto
  | ImagePreviewDto
  | VideoPreviewDto
  | BinaryPreviewDto;

/** 同步扫描结果 DTO */
export interface ScanResultDto extends ScanResult {
  kbId: number;
}

/** 导入预扫描（DTO 视图） */
export interface ImportPreScanDto {
  totalFiles: number;
  skippedNoPermission: number;
  oversizeFiles: number;
  duplicated: number;
  limitHit: boolean;
}

/** 异步导入结果 */
export interface ImportResultDto {
  taskId: string;
  kbId: number;
  target: string;
  preScan: ImportPreScanDto;
}
/** 编辑器写回结果 */
export interface WriteContentResultDto {
  docId: string;
  /** 写入后的文件字节数 */
  sizeBytes: number;
  /** 写入后的文件 mtime（ms） */
  mtimeMs: number;
  /** 写入后内容的 SHA-256（客户端应缓存此值作为下次保存的乐观锁基准） */
  sha256: string;
  /** 重新解析后的正文字符数；解析失败时为 null */
  charCount: number | null;
  /** 覆盖前备份路径；首次写入或备份被跳过时为 null */
  backupPath: string | null;
  /** 向量索引是否已同步重建 */
  reindexed: boolean;
  /** 索引未重建的原因（如 AI 服务不可用）；成功时为 null */
  reindexError: string | null;
}

/** 编辑器读取原文结果（未做任何提取变换的原始文件内容） */
export interface ReadTextResultDto {
  docId: string;
  /** 小写无点扩展名 */
  ext: string;
  fileName: string;
  content: string;
  /** 内容 SHA-256，作为下次保存的乐观锁基准（expectedSha256） */
  sha256: string;
  sizeBytes: number;
  mtimeMs: number;
}
