import { Play } from 'lucide-react';
import { Button } from '@/components/ui/Button/Button';
import type { TaskSummary } from '@/components/business/GlobalTaskBar/GlobalTaskBar';

export interface ResumeTaskBannerProps {
  pendingTasks: TaskSummary[];
  onResumeAll: () => void;
  onDismiss: () => void;
  isLoading?: boolean;
}

export function ResumeTaskBanner({
  pendingTasks,
  onResumeAll,
  onDismiss,
  isLoading = false,
}: ResumeTaskBannerProps) {
  if (pendingTasks.length === 0) {
    return null;
  }

  return (
    <div
      className="flex h-10 items-center gap-3 border-l-4 border-warning bg-surface px-4 shadow-sm"
      role="alert"
      aria-live="polite"
    >
      <Play className="h-4 w-4 shrink-0 text-warning" />
      <span className="flex-1 text-body-sm text-text-primary">
        检测到 {pendingTasks.length} 个未完成的任务，是否继续？
      </span>
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={onDismiss}
          disabled={isLoading}
        >
          忽略
        </Button>
        <Button
          variant="solid"
          size="sm"
          onClick={onResumeAll}
          isLoading={isLoading}
        >
          全部恢复
        </Button>
      </div>
    </div>
  );
}

ResumeTaskBanner.displayName = 'ResumeTaskBanner';
