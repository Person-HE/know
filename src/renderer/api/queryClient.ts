import { QueryClient } from '@tanstack/react-query';
import { notifyError } from '@/utils/notify';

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
      // 系统性兜底：任何未显式处理 onError 的 mutation 失败都给出 toast，
      // 杜绝「写操作静默失败」（缺陷 #4）。页面已自带 onError 的不会重复触发。
      onError: (err: unknown) => notifyError(err),
    },
  },
});

export default queryClient;
