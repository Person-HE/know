import client from './client';
import type {
  ApiResponse,
  ResolvedDocument,
  Preview,
  TreeNode,
  Paginated,
  ScanResult,
  DocumentTextContent,
  WriteContentResult,
} from '../types';

export interface ListDocumentsParams {
  page?: number;
  pageSize?: number;
  status?: string;
  keyword?: string;
}

export interface ScanRequest {
  dir: string;
}

export interface UpdateContentRequest {
  /** Full file content (overwrite) */
  content: string;
  /** Optimistic lock: sha256 read before edit; mismatch → 409 (KBB010) */
  expectedSha256?: string | null;
}

export interface CreateDocumentRequest {
  /** Target dir relative to KB root; '' or '/' = root */
  dir?: string;
  /** File name; defaults to 未命名.md, auto-appends .md and de-duplicates */
  name?: string;
}

/** Document list / tree / content APIs. `kbId` is number. */
export const documentApi = {
  listByKb: async (kbId: number, params?: ListDocumentsParams) => {
    const res = await client.get<ApiResponse<Paginated<ResolvedDocument>>>(`/knowledge-bases/${kbId}/documents`, { params });
    return res.data.data!;
  },

  getDetail: async (docId: string) => {
    const res = await client.get<ApiResponse<ResolvedDocument>>(`/documents/${docId}`);
    return res.data.data!;
  },

  delete: async (docId: string) => {
    await client.delete(`/documents/${docId}`);
  },

  preview: async (docId: string) => {
    const res = await client.get<ApiResponse<Preview>>(`/documents/${docId}/preview`);
    return res.data.data!;
  },

  scan: async (kbId: number, data: ScanRequest) => {
    const res = await client.post<ApiResponse<ScanResult>>(`/knowledge-bases/${kbId}/scan`, data);
    return res.data.data!;
  },

  /** Create a Markdown doc under the selected directory; returns the new doc detail */
  create: async (kbId: number, data: CreateDocumentRequest) => {
    const res = await client.post<ApiResponse<ResolvedDocument>>(`/knowledge-bases/${kbId}/documents`, data);
    return res.data.data!;
  },

  getTree: async (kbId: number) => {
    const res = await client.get<ApiResponse<TreeNode[]>>(`/knowledge-bases/${kbId}/tree`);
    return res.data.data!;
  },

  /** Editor: read raw file content (no extraction transforms) */
  getContent: async (docId: string) => {
    const res = await client.get<ApiResponse<DocumentTextContent>>(`/documents/${docId}/content`);
    return res.data.data!;
  },

  /** Editor: full overwrite + reindex */
  updateContent: async (docId: string, data: UpdateContentRequest) => {
    const res = await client.put<ApiResponse<WriteContentResult>>(`/documents/${docId}/content`, data);
    return res.data.data!;
  },
};
