import { useParams } from 'react-router-dom';
import { AppShell } from '@/app/layout/AppShell';
import { EmptyState } from '@/ui/EmptyState';
import { FileDiff } from 'lucide-react';

/** 草稿对照 · 单份草稿的 diff 确认（占位） */
export function DraftDiffPage() {
  const { draftId } = useParams<{ draftId: string }>();

  return (
    <AppShell>
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          icon={<FileDiff />}
          title="草稿对照"
          description={draftId ? `正在查看草稿 ${draftId}` : '选择一份草稿以查看差异。'}
        />
      </div>
    </AppShell>
  );
}

DraftDiffPage.displayName = 'DraftDiffPage';
