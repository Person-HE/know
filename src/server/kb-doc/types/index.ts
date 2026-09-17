// src/server/kb-doc/types/index.ts
/** kb-doc 领域类型。契约测试断言其与 schema/DTO 严格一致。 */

export const DOCUMENT_STATUS = ['pending', 'parsing', 'indexed', 'failed'] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUS)[number];

export const DOCUMENT_TYPE = ['file', 'dir'] as const;
export type DocumentType = (typeof DOCUMENT_TYPE)[number];

export const META_SCOPE = ['system', 'user'] as const;
export type MetaScope = (typeof META_SCOPE)[number];

/** 系统元数据键（ai-engine 写入，kb-doc 读取消费） */
export const SYS_META_TITLE = 'title';
export const SYS_META_SUMMARY = 'summary';
export const SYS_META_KEYWORDS = 'keywords';

/** 用户元数据键（draft-profile 写入） */
export const USER_META_TAG = 'tag';

/** 全部文档级元数据键白名单 */
export const DOC_META_KEYS = [
  SYS_META_TITLE,
  SYS_META_SUMMARY,
  SYS_META_KEYWORDS,
  USER_META_TAG,
] as const;
export type DocMetaKey = (typeof DOC_META_KEYS)[number];

export function isDocMetaKey(key: string): key is DocMetaKey {
  return (DOC_META_KEYS as readonly string[]).includes(key);
}

/** kb 级图表虚拟键行 doc_id（graph 模块经 upsertMeta 挂 chart.html） */
export const KB_CHART_DOC_ID = 'kb_chart';

/** 文档元数据行 */
export interface DocumentMetaEntry {
  docId: string;
  kbId: number;
  metaKey: DocMetaKey | string;
  scope: MetaScope;
  /** JSON 值（小值）；大值（chart）走 filePath */
  value: string | null;
  /** 相对知识库根的文件路径（仅大值） */
  filePath: string | null;
  sortNo: number;
}

/** 文档列表过滤参数（架构 1.2 三态搜索） */
export interface DocumentListQuery {
  /** 目录前缀筛选 */
  dir?: string;
  /** 扩展名多选（小写无点） */
  ext?: string[];
  /** 标题/文件名模糊（meta.title 优先，name 兜底） */
  title?: string;
  /** 解析状态多选 */
  status?: DocumentStatus[];
  /** 变更时间区间 YYYY-MM-DD（≥2026-01-01） */
  changedFrom?: string;
  changedUntil?: string;
  /** 创建时间区间 */
  createdFrom?: string;
  createdUntil?: string;
  /** 标签筛选（任一命中 tag 元数据） */
  tag?: string;
}

export type DocumentSortKey = 'filename' | 'changed' | 'created';

export interface DocumentListOptions {
  query: DocumentListQuery;
  sort: DocumentSortKey;
  page: number;
  pageSize: number;
  /** 是否 join 元数据输出 title/summary/keywords/tags */
  resolved: boolean;
}

/** 同步扫描结果 */
export interface ScanResult {
  scanned: number;
  added: number;
  changed: number;
  unchanged: number;
  removed: number;
  dirs: number;
  files: number;
  exceededLimits: boolean;
}

/** 导入预扫描结果 */
export interface ImportPreScan {
  totalFiles: number;
  skippedNoPermission: number;
  oversizeFiles: number;
  duplicated: number;
  limitHit: boolean;
}