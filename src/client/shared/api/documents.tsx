import client from './client';
import type { ApiResponse, DocumentStatus } from '@/shared/types';

/* 文档 API 契约：字段与 know-rag/src/know_rag/api/v1.py 的真实返回一一对应。
   kbId 在后端是 int，前端 store 存 number；保留 string 兼容旧调用点。
   此前本文件把返回写成 Promise<unknown>，导致 20+ 处历史类型错误，
   现按真实结构补齐，不再用 any/unknown 掩盖。 */

export interface ListDocumentsParams {
  page?: number;
  pageSize?: number;
  search?: string;
  keyword?: string;
  status?: string;
  [key: string]: unknown;
}

export interface ScanRequest {
  paths?: string[];
  recursive?: boolean;
  [key: string]: unknown;
}

export interface UpdateContentRequest {
  content: string;
  expectedSha256?: string;
  [key: string]: unknown;
}

export interface CreateDocumentRequest {
  name: string;
  relPath?: string;
  path?: string;
  content?: string;
  [key: string]: unknown;
}

export interface IngestUrlRequest {
  url: string;
  [key: string]: unknown;
}

/** GET /knowledge-bases/{id}/documents 的真实元素（ok(data) 是数组，不是 {items}） */
export interface DocumentItem {
  id: string;
  kbId: number;
  relPath: string;
  name: string;
  ext: string;
  docType: 'file' | 'dir';
  sizeBytes: number;
  mtimeMs: number;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  indexedAt: string;
  createdAt: string;
  updatedAt: string;
  parseStatus?: string | null;
  parseErrorCode?: string | null;
  parseError?: string | null;
  pageCount?: number | null;
  [key: string]: unknown;
}

/** GET /knowledge-bases/{id}/tree 的真实节点 */
export interface DocumentTreeNode {
  name: string;
  relPath: string;
  type: 'file' | 'dir';
  docId: string | null;
  parseStatus: DocumentStatus | null;
  parseErrorCode?: string | null;
  fileSize: number | null;
  children: DocumentTreeNode[];
}

/** GET /documents/{id}/preview 的真实返回（后端只产出 markdown / text 两档） */
export interface DocumentPreview {
  docId: string;
  fileName: string;
  fileSize: number;
  previewType: 'markdown' | 'text';
  contentUrl: string;
  parseStatus?: DocumentStatus | null;
  parseErrorCode?: string | null;
}

/** GET /documents/{id}/content 的真实返回 */
export interface DocumentContent {
  docId: string;
  ext: string;
  fileName: string;
  content: string;
  sha256: string;
  sizeBytes: number;
  mtimeMs: number;
  editable: boolean;
  parseStatus?: string | null;
  extractFormat?: string | null;
  extractNotes?: string[];
}

/** PUT /documents/{id}/content 的真实返回 */
export interface UpdateContentResult {
  docId: string;
  sizeBytes: number;
  mtimeMs: number;
  sha256: string;
  charCount: number;
  backupPath: string;
  reindexed?: boolean;
  reindexReason?: string;
  [key: string]: unknown;
}

/** POST /knowledge-bases/{id}/scan 的真实返回（真实调度任务，不是伪造完成态） */
export interface ScanResult {
  scanned: number;
  added: number;
  changed: number;
  unchanged: number;
  removed: number;
  dirs: number;
  files: number;
  exceededLimits: boolean;
  taskId: string;
  taskStatus: string;
}

export interface DocumentApi {
  listByKb(kbId: number | string, params?: ListDocumentsParams): Promise<DocumentItem[]>;
  preview(docId: string): Promise<DocumentPreview>;
  scan(kbId: number | string, body: ScanRequest): Promise<ScanResult>;
  create(kbId: number | string, body: CreateDocumentRequest): Promise<DocumentItem>;
  getTree(kbId: number | string): Promise<DocumentTreeNode[]>;
  updateContent(docId: string, body: UpdateContentRequest): Promise<UpdateContentResult>;
  getContent(docId: string): Promise<DocumentContent>;
}

export const documentApi: DocumentApi = {
  async listByKb(kbId, params = {}) {
    const res = await client.get<ApiResponse<DocumentItem[]>>(`/knowledge-bases/${kbId}/documents`, { params });
    return res.data.data!;
  },
  async preview(docId) {
    const res = await client.get<ApiResponse<DocumentPreview>>(`/documents/${docId}/preview`);
    return res.data.data!;
  },
  async scan(kbId, body) {
    const res = await client.post<ApiResponse<ScanResult>>(`/knowledge-bases/${kbId}/scan`, body);
    return res.data.data!;
  },
  async create(kbId, body) {
    const res = await client.post<ApiResponse<DocumentItem>>(`/knowledge-bases/${kbId}/documents`, body);
    return res.data.data!;
  },
  async getTree(kbId) {
    const res = await client.get<ApiResponse<DocumentTreeNode[]>>(`/knowledge-bases/${kbId}/tree`);
    return res.data.data!;
  },
  async updateContent(docId, body) {
    const res = await client.put<ApiResponse<UpdateContentResult>>(`/documents/${docId}/content`, body);
    return res.data.data!;
  },
  async getContent(docId) {
    const res = await client.get<ApiResponse<DocumentContent>>(`/documents/${docId}/content`);
    return res.data.data!;
  },
};
