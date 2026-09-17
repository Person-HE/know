import { cn } from '@/utils/cn';

export interface TaskSummary {
  id: string;
  /** 与后端 TaskType 归一后的取值对齐（distill_file / distill_folder 合并为 distill） */
  type: 'import' | 'parse' | 'distill' | 'graph' | 'index';
  progress: number | null;
  status: 'running' | 'paused' | 'error';
  name: string;
}

export interface GlobalTaskBarProps {
  tasks: TaskSummary[];
  isExpanded: boolean;
  onToggleExpand: () => void;
  onPause: (taskId: string) => void;
  onResume: (taskId: string) => void;
  onViewLog: (taskId: string) => void;
}

export function GlobalTaskBar({
  tasks,
  isExpanded,
  onToggleExpand,
  onPause,
  onResume,
  onViewLog,
}: GlobalTaskBarProps) {
  if (tasks.length === 0) {
    return (
      <div className="h-1 w-full bg-transparent" aria-hidden="true" />
    );
  }

  const primaryTask = tasks[0];
  const progress = primaryTask?.progress;
  const hasError = tasks.some((t) => t.status === 'error');
  const isPaused = primaryTask?.status === 'paused';

  return (
    <div
      className="w-full border-b border-primary-300 bg-surface shadow-sm"
      style={{ height: isExpanded ? 40 : 4 }}
    >
      {isExpanded ? (
        <div className="flex h-full items-center gap-3 px-3">
          <div className="flex-1 overflow-hidden">
            <div className="h-1.5 w-full rounded-full bg-primary-100">
              <div
                className="h-full rounded-full bg-primary transition-all duration-slow"
                style={{ width: progress != null ? `${progress}%` : '100%' }}
              />
            </div>
          </div>
          <span className="shrink-0 text-caption text-text-secondary">
            {primaryTask?.name ?? '任务进行中…'}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {isPaused ? (
              <button
                className="rounded p-1 text-text-secondary hover:bg-surface-hover hover:text-text-primary"
                onClick={() => primaryTask && onResume(primaryTask.id)}
                aria-label="恢复"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3" /></svg>
              </button>
            ) : (
              <button
                className="rounded p-1 text-text-secondary hover:bg-surface-hover hover:text-text-primary"
                onClick={() => primaryTask && onPause(primaryTask.id)}
                aria-label="暂停"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" /><rect x="14" y="4" width="4" height="16" /></svg>
              </button>
            )}
            <button
              className="rounded p-1 text-text-secondary hover:bg-surface-hover hover:text-text-primary"
              onClick={onToggleExpand}
              aria-label="收起"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><polyline points="18 15 12 9 6 15" /></svg>
            </button>
          </div>
        </div>
      ) : (
        <div
          className="flex h-1 cursor-pointer items-center hover:h-1.5"
          onClick={onToggleExpand}
          role="button"
          aria-label="展开任务栏"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onToggleExpand();
            }
          }}
        >
          <div className="h-full w-full overflow-hidden rounded-full bg-primary-100">
            <div
              className={cn(
                'h-full rounded-full bg-primary transition-all duration-slow',
                hasError && 'bg-error',
                isPaused && 'bg-warning'
              )}
              style={{ width: progress != null ? `${progress}%` : '100%' }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

GlobalTaskBar.displayName = 'GlobalTaskBar';
