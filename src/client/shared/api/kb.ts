import client from './client';
import type { ApiResponse, KnowledgeBase } from '../types';

export interface CreateKbRequest {
  name: string;
  description?: string;
  sourcePath?: string;
}

export interface UpdateKbRequest {
  name?: string;
  description?: string;
}

export interface SetReadonlyRequest {
  isReadonly: boolean;
}

/** Knowledge-base CRUD. All path `id` params are number. */
export const kbApi = {
  list: async () => {
    const res = await client.get<ApiResponse<KnowledgeBase[]>>('/knowledge-bases');
    return res.data.data!;
  },

  get: async (id: number) => {
    const res = await client.get<ApiResponse<KnowledgeBase>>(`/knowledge-bases/${id}`);
    return res.data.data!;
  },

  create: async (data: CreateKbRequest) => {
    const res = await client.post<ApiResponse<KnowledgeBase>>('/knowledge-bases', data);
    return res.data.data!;
  },

  update: async (id: number, data: UpdateKbRequest) => {
    const res = await client.put<ApiResponse<KnowledgeBase>>(`/knowledge-bases/${id}`, data);
    return res.data.data!;
  },

  delete: async (id: number) => {
    await client.delete(`/knowledge-bases/${id}`);
  },

  setReadonly: async (id: number, data: SetReadonlyRequest) => {
    const res = await client.put<ApiResponse<KnowledgeBase>>(`/knowledge-bases/${id}/readonly`, data);
    return res.data.data!;
  },
};
