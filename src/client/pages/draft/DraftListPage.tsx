import { AppShell } from '@/app/layout/AppShell';
import { EmptyState } from '@/ui/EmptyState';
import { FileStack } from 'lucide-react';

/** 草稿列表 · 解冻产物待确认（占位） */
export function DraftListPage() {
  return (
    <AppShell>
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          icon={<FileStack />}
          title="融水草稿"
          description="蒸馏生成的修改草稿在此待你确认。每一份都是一次相变的痕迹。"
        />
      </div>
    </AppShell>
  );
}

DraftListPage.displayName = 'DraftListPage';
