import { Navigate } from 'react-router-dom';
import { ROUTES } from '@/shared/constants/routes';
import { Button } from '@/ui';

export function NotFoundPage() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 bg-bg">
      <p className="font-mono text-caption tracking-widest text-text-muted">404 · 裂隙外</p>
      <h1 className="text-h2 text-text">这块冻土不存在</h1>
      <p className="max-w-sm text-body text-text-secondary">
        你请求的路径不在当前样方坐标系内。返回工作台继续解冻。
      </p>
      <Button onClick={() => window.location.replace(`#${ROUTES.WORKSPACE}`)}>回到工作台</Button>
      <Navigate to={ROUTES.WORKSPACE} replace />
    </div>
  );
}
