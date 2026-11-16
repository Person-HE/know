import client from './client';
import type { ApiResponse, Task, TaskProgress, Paginated } from '../types';

export interface ListTasksParams {
  page?: number;
  pageSize?: number;
  status?: string;
  type?: string;
  /** number kbId — query param is serialized as string by axios */
  kbId?: number;
}

export const taskApi = {
  list: async (params?: ListTasksParams) => {
    const res = await client.get<ApiResponse<Paginated<Task>>>('/tasks', { params });
    return res.data.data!;
  },

  getById: async (taskId: string) => {
    const res = await client.get<ApiResponse<Task>>(`/tasks/${taskId}`);
    return res.data.data!;
  },

  getProgress: async (taskId: string) => {
    const res = await client.get<ApiResponse<TaskProgress>>(`/tasks/progress/${taskId}`);
    return res.data.data!;
  },

  pause: async (taskId: string) => {
    await client.post(`/tasks/${taskId}/pause`);
  },

  resume: async (taskId: string) => {
    await client.post(`/tasks/${taskId}/resume`);
  },

  cancel: async (taskId: string) => {
    await client.post(`/tasks/${taskId}/cancel`);
  },
};
