import { AppShell } from '@/app/layout/AppShell';
import { EmptyState } from '@/ui/EmptyState';
import { LayoutGrid } from 'lucide-react';

/** 工作台 · 暂为壳层占位，页面内容后续接入 */
export function WorkspacePage() {
  return (
    <AppShell>
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          icon={<LayoutGrid />}
          title="工作台"
          description="冻土样方的主控台。文档树、任务队列与融水草稿将在此汇聚。"
        />
      </div>
    </AppShell>
  );
}

WorkspacePage.displayName = 'WorkspacePage';
