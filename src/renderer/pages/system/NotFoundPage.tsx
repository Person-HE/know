import { useNavigate } from 'react-router-dom';
import { FileQuestion } from 'lucide-react';
import { Button } from '@/components/ui/Button/Button';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { MainLayout } from '@/components/layout/MainLayout/MainLayout';

export function NotFoundPage() {
  const navigate = useNavigate();

  return (
    <MainLayout
      header={
        <div className="flex items-center gap-4">
          <span className="text-body font-medium text-text-primary">页面未找到</span>
        </div>
      }
      aside={undefined}
      statusbar={<span>404</span>}
    >
      <div className="flex flex-1 items-center justify-center">
        <EmptyState
          icon={<FileQuestion />}
          title="页面不存在"
          description="您访问的页面不存在或已被移动"
          action={
            <Button onClick={() => navigate('/')}>
              返回首页
            </Button>
          }
        />
      </div>
    </MainLayout>
  );
}

NotFoundPage.displayName = 'NotFoundPage';
