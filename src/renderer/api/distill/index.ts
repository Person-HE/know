import client from '../client';
import type { ApiResponse, Task } from '@/types';

export interface DistillRequest {
  docId?: string;
  folderRelPath?: string;
  maxChars?: number;
  recursive?: boolean;
}

export const distillApi = {
  startDistill: async (kbId: number, data: DistillRequest) => {
    const res = await client.post<ApiResponse<Task>>(`/knowledge-bases/${kbId}/distill`, data);
    return res.data.data!;
  },
};
