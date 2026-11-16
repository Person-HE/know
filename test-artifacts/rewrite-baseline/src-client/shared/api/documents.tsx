import client from './client';

// 注意：本文件在 2026-11-09 因恢复/重写过程被截断（仅剩未闭合的 import 块），
// 此处按 api/index.ts 的导出契约与 documentApi 的真实调用点重建。
// 路由与 src/server/kb-doc 的真实端点对齐（kbDocModule 挂在 /api/v1 下）。

export interface ListDocumentsParams {
  page?: number;
  pageSize?: number;
  search?: string;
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
  [key: string]: unknown;
}

export interface CreateDocumentRequest {
  name: string;
  path?: string;
  content?: string;
  [key: string]: unknown;
}

export interface IngestUrlRequest {
  url: string;
  [key: string]: unknown;
}

export interface DocumentApi {
  listByKb(kbId: string, params?: ListDocumentsParams): Promise<unknown>;
  preview(docId: string): Promise<unknown>;
  scan(kbId: string, body: ScanRequest): Promise<unknown>;
  create(kbId: string, body: CreateDocumentRequest): Promise<unknown>;
  getTree(kbId: string): Promise<unknown>;
  updateContent(docId: string, body: UpdateContentRequest): Promise<unknown>;
  getContent(docId: string): Promise<unknown>;
}

export const documentApi: DocumentApi = {
  async listByKb(kbId: string, params: ListDocumentsParams = {}) {
    const res = await client.get(`/knowledge-bases/${kbId}/documents`, { params });
    return res.data.data;
  },
  async preview(docId: string) {
    const res = await client.get(`/documents/${docId}/preview`);
    return res.data.data;
  },
  async scan(kbId: string, body: ScanRequest) {
    const res = await client.post(`/knowledge-bases/${kbId}/scan`, body);
    return res.data.data;
  },
  async create(kbId: string, body: CreateDocumentRequest) {
    const res = await client.post(`/knowledge-bases/${kbId}/documents`, body);
    return res.data.data;
  },
  async getTree(kbId: string) {
    const res = await client.get(`/knowledge-bases/${kbId}/tree`);
    return res.data.data;
  },
  async updateContent(docId: string, body: UpdateContentRequest) {
    const res = await client.put(`/documents/${docId}/content`, body);
    return res.data.data;
  },
  async getContent(docId: string) {
    const res = await client.get(`/documents/${docId}/content`);
    return res.data.data;
  },
};
