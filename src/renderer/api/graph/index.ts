import client from '../client';
import type { ApiResponse, GraphData } from '@/types';

export interface GenerateGraphRequest {
  fullRebuild?: boolean;
  topM?: number;
  simThreshold?: number;
  minConfidence?: number;
}

export interface UpdateEdgesRequest {
  edges: Array<{
    source: string;
    target: string;
    relationType: string;
    relationDesc?: string;
    confidence?: number;
    isDirected?: boolean;
  }>;
}

export type ExportFormat = 'json' | 'csv' | 'graphml';

export const graphApi = {
  getData: async (kbId: number) => {
    const res = await client.get<ApiResponse<GraphData>>(`/knowledge-bases/${kbId}/graph`);
    return res.data.data!;
  },

  generate: async (kbId: number, data?: GenerateGraphRequest) => {
    const res = await client.post<ApiResponse<{ taskId: string }>>(`/knowledge-bases/${kbId}/graph`, data);
    return res.data.data!;
  },

  updateEdges: async (kbId: number, data: UpdateEdgesRequest) => {
    await client.patch(`/knowledge-bases/${kbId}/graph/edges`, data);
  },

  deleteEdge: async (kbId: number, edgeId: string) => {
    await client.delete(`/knowledge-bases/${kbId}/graph/edges/${edgeId}`);
  },

  exportGraph: async (kbId: number, format: ExportFormat = 'json') => {
    // 后端直接 send 原始内容（非 ApiResponse 信封），用 blob 接收以便前端触发下载
    const res = await client.get(`/knowledge-bases/${kbId}/graph/export`, {
      params: { format },
      responseType: 'blob',
    });
    return res.data as Blob;
  },
};
