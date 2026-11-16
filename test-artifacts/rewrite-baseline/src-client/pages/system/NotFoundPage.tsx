import { useNavigate } from 'react-router-dom';
import { AppShell } from '@/app/layout/AppShell';
import { EmptyState } from '@/ui/EmptyState';
import { Button } from '@/ui/Button';
import { ROUTES } from '@/shared/constants/routes';
import { Snowflake } from 'lucide-react';

/** 404 · 迷失在冻原 */
export function NotFoundPage() {
  const navigate = useNavigate();

  return (
    <AppShell>
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          icon={<Snowflake />}
          title="页面未解冻"
          description="这片冻原上没有你要找的路径。"
          action={
            <Button variant="secondary" onClick={() => navigate(ROUTES.WORKSPACE)}>
              回到工作台
            </Button>
          }
        />
      </div>
    </AppShell>
  );
}

NotFoundPage.displayName = 'NotFoundPage';
