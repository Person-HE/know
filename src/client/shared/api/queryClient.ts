import { QueryClient } from '@tanstack/react-query';
import { notifyError } from '@/shared/utils/notify';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
    mutations: {
      retry: 0,
      // 系统性兜底：任何未显式处理 onError 的 mutation 失败都给出 toast
      onError: (err: unknown) => notifyError(err),
    },
  },
});

export default queryClient;
