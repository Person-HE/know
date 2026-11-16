import { AppShell } from '@/app/layout/AppShell';
import { EmptyState } from '@/ui/EmptyState';
import { Network } from 'lucide-react';

/** 图谱 · 裂隙网络可视化（占位） */
export function GraphPage() {
  return (
    <AppShell>
      <div className="flex flex-1 items-center justify-center p-6 crack-grid">
        <EmptyState
          icon={<Network />}
          title="裂隙图谱"
          description="知识节点与裂隙边构成的网络。构建图谱任务后此处将生长出裂纹。"
        />
      </div>
    </AppShell>
  );
}

GraphPage.displayName = 'GraphPage';
