import { Suspense, useEffect } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { Toaster } from 'sonner';
import { useQuery } from '@tanstack/react-query';
import { useKbStore } from '@/stores';
import { kbApi } from '@/api/kb';
import { kbKeys } from '@/api/queryKeys';
import { ROUTES } from '@/constants/routes';

function RouterInitializer() {
  const navigate = useNavigate();
  const location = useLocation();
  const currentKbId = useKbStore((state) => state.currentKbId);

  // 根路径重定向到 /workspace
  useEffect(() => {
    if (location.pathname === '/') {
      navigate(ROUTES.WORKSPACE, { replace: true });
    }
  }, [location.pathname, navigate]);

  // 当前知识库详情：name / isReadonly 以后端为唯一权威源。
  // 修复 #9（localStorage 陈旧值与后端不一致）、#20（刷新后当前库丢失）、
  // #23（设置页首次进入名称为空）——三者同源，均为前端本地缓存冒充权威。
  const { data: kbDetail } = useQuery({
    queryKey: kbKeys.detail(currentKbId ?? -1),
    queryFn: () => kbApi.get(currentKbId!),
    enabled: !!currentKbId,
    staleTime: 30_000,
  });

  useEffect(() => {
    if (!kbDetail || !currentKbId || kbDetail.id !== currentKbId) return;
    const { currentKbName, isReadonly, setCurrentKb } = useKbStore.getState();
    if (currentKbName !== kbDetail.name || isReadonly !== kbDetail.isReadonly) {
      setCurrentKb(kbDetail.id, kbDetail.name, kbDetail.isReadonly);
    }
  }, [kbDetail, currentKbId]);

  return <Outlet />;
}

function App() {
  return (
    <div className="flex h-full flex-col overflow-hidden">
      <Suspense
        fallback={
          <div className="flex h-full items-center justify-center">
            <div className="text-text-muted">加载中...</div>
          </div>
        }
      >
        <RouterInitializer />
      </Suspense>
      <Toaster position="top-right" richColors closeButton />
    </div>
  );
}

export default App;
