import { AppShell } from '@/app/layout/AppShell';
import { EmptyState } from '@/ui/EmptyState';
import { Sprout } from 'lucide-react';

/** 样方列表 · 知识库管理（占位） */
export function LibrariesPage() {
  return (
    <AppShell>
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          icon={<Sprout />}
          title="冻土样方"
          description="每一块样方是一套独立的知识库。创建、切换与监测都在这里。"
        />
      </div>
    </AppShell>
  );
}

LibrariesPage.displayName = 'LibrariesPage';
