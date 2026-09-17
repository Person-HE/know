import client from '../client';
import type {
  ApiResponse,
  Document,
  ResolvedDocument,
  Preview,
  TreeNode,
  Paginated,
  ScanResult,
  DocumentTextContent,
  WriteContentResult,
} from '@/types';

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
  /** 完整文件内容（全量覆盖） */
  content: string;
  /** 乐观锁：编辑前读到的 sha256；与实际不一致时后端返回 409（KBB010） */
  expectedSha256?: string | null;
}

export interface CreateDocumentRequest {
  /** 目标目录（相对库根；'' 或 '/' = 库根） */
  dir?: string;
  /** 文件名；缺省为「未命名.md」，自动补全 .md 后缀并去重 */
  name?: string;
}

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

  /** 选中目录内新建 Markdown 文档，返回新建文档详情 */
  create: async (kbId: number, data: CreateDocumentRequest) => {
    const res = await client.post<ApiResponse<ResolvedDocument>>(`/knowledge-bases/${kbId}/documents`, data);
    return res.data.data!;
  },

  getTree: async (kbId: number) => {
    const res = await client.get<ApiResponse<TreeNode[]>>(`/knowledge-bases/${kbId}/tree`);
    return res.data.data!;
  },

  /** 编辑器：读取原始文件内容（未做任何提取变换） */
  getContent: async (docId: string) => {
    const res = await client.get<ApiResponse<DocumentTextContent>>(`/documents/${docId}/content`);
    return res.data.data!;
  },

  /** 编辑器：全量写回并重建索引 */
  updateContent: async (docId: string, data: UpdateContentRequest) => {
    const res = await client.put<ApiResponse<WriteContentResult>>(`/documents/${docId}/content`, data);
    return res.data.data!;
  },
};
