import { AppShell } from '@/app/layout/AppShell';
import { EmptyState } from '@/ui/EmptyState';
import { MessageSquare } from 'lucide-react';

/** 问答 · 融水对话（占位） */
export function ChatPage() {
  return (
    <AppShell>
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          icon={<MessageSquare />}
          title="融水问答"
          description="基于当前样方的检索问答。选择样方后即可开始对话。"
        />
      </div>
    </AppShell>
  );
}

ChatPage.displayName = 'ChatPage';
