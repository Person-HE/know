import { useQuery } from '@tanstack/react-query';
import { taskApi } from '../api/tasks';
import { taskKeys } from '../api/queryKeys';
import type { TaskProgress } from '../types';

/** Poll task progress every 1s until percent >= 100. */
export function useTaskProgress(taskId: string | null, enabled = true) {
  return useQuery<TaskProgress | null>({
    queryKey: taskKeys.progress(taskId ?? ''),
    queryFn: async () => {
      if (!taskId) return null;
      try {
        return await taskApi.getProgress(taskId);
      } catch {
        return null;
      }
    },
    enabled: enabled && !!taskId,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) return 1000;
      if (data.percent >= 100) return false;
      return 1000;
    },
  });
}
