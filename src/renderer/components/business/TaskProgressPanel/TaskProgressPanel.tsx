import { Play, Pause, Eye, Trash2, RotateCcw, AlertCircle } from 'lucide-react';
import { cn } from '@/utils/cn';
import { Badge } from '@/components/ui/Badge/Badge';
import { ProgressBar } from '@/components/ui/ProgressBar/ProgressBar';
import { Button } from '@/components/ui/Button/Button';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { ReadonlyGuard } from '@/components/business/ReadonlyGuard/ReadonlyGuard';
import { errorMessage } from '@/utils/errorMessage';
import type { Task } from '@/types';

export interface TaskProgressPanelProps {
  tasks: Task[];
  isReadonly?: boolean;
  onPause: (taskId: string) => void;
  onResume: (taskId: string) => void;
  onCancel: (taskId: string) => void;
  onDiscard: (taskId: string) => void;
  onViewLog: (taskId: string) => void;
}

function taskStatusLabel(status: Task['status']): { label: string; variant: 'info' | 'warning' | 'error' | 'success' | 'default' } {
  switch (status) {
    case 'running': return { label: '进行中', variant: 'info' };
    case 'paused': return { label: '已暂停', variant: 'warning' };
    case 'completed': return { label: '已完成', variant: 'success' };
    case 'failed': return { label: '失败', variant: 'error' };
    case 'cancelled': return { label: '已取消', variant: 'default' };
    case 'pending': return { label: '等待中', variant: 'default' };
    default: return { label: status, variant: 'default' };
  }
}

function taskTypeLabel(type: Task['type']): string {
  switch (type) {
    case 'import': return '导入';
    case 'parse': return '解析';
    case 'distill_file': return '蒸馏';
    case 'distill_folder': return '馆长寄语';
    case 'graph': return '图谱';
    case 'index': return '索引';
    default: return type;
  }
}

export function TaskProgressPanel({
  tasks,
  isReadonly = false,
  onPause,
  onResume,
  onCancel,
  onDiscard,
  onViewLog,
}: TaskProgressPanelProps) {
  if (tasks.length === 0) {
    return (
      <EmptyState
        icon={<RotateCcw size={24} className="text-text-tertiary" />}
        title="暂无进行中的任务"
        description="导入文件或发起蒸馏后，任务将在此显示"
        className="py-8"
      />
    );
  }

  return (
    <div className="flex h-full flex-col gap-2 overflow-y-auto pb-2">
      {tasks.map((task) => {
        const { label, variant } = taskStatusLabel(task.status);
        const isDone = task.status === 'completed' || task.status === 'cancelled';
        const isError = task.status === 'failed';
        const isRunning = task.status === 'running' || task.status === 'paused';
        const isActive = isRunning;

        // Extract display name from payload
        // 后端 TaskDto 未下发 payload 字段，此处必须防御性取值，否则整页崩溃
        const payload = task.payload as
          | { kind?: string; sourcePath?: string; docIds?: string[] }
          | undefined;
        let displayName = '';
        switch (payload?.kind) {
          case 'import':
            displayName = `导入：${payload?.sourcePath?.split('/').pop() ?? '未知'}`;
            break;
          case 'parse':
            displayName = `解析：${payload?.docIds?.length ?? 0} 个文件`;
            break;
          case 'distill_file':
            displayName = '文档蒸馏';
            break;
          case 'distill_folder':
            displayName = '馆长寄语';
            break;
          default:
            displayName = taskTypeLabel(task.type);
        }

        return (
          <div
            key={task.id}
            className={cn(
              'rounded-md border bg-surface p-3',
              isActive && 'border-primary/30',
              isError && 'border-error/30'
            )}
          >
            <div className="mb-2 flex items-center gap-2">
              <span className="truncate text-body-sm font-medium text-text-primary">
                {displayName}
              </span>
              <Badge variant={variant} size="sm">{label}</Badge>
            </div>

            {/* Progress bar */}
            {isActive && (
              <div className="mb-2">
                <ProgressBar
                  value={null}
                  status={task.status === 'paused' ? 'paused' : 'running'}
                  size="sm"
                  className="w-full"
                />
              </div>
            )}

            {/* Error message */}
            {isError && task.errorMessage && (
              <div className="mb-2 flex items-start gap-1.5 text-caption text-error">
                <AlertCircle size={12} className="mt-0.5 shrink-0" />
                <span className="flex-1 truncate">{errorMessage(task.errorMessage)}</span>
              </div>
            )}

            {/* Actions */}
            <div className="flex items-center gap-1">
              {task.status === 'paused' && (
                <ReadonlyGuard disabled={isReadonly}>
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => onResume(task.id)}
                    aria-label="恢复任务"
                  >
                    <Play size={12} className="shrink-0" />
                    <span className="sr-only">恢复</span>
                  </Button>
                </ReadonlyGuard>
              )}
              {task.status === 'running' && (
                <ReadonlyGuard disabled={isReadonly}>
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => onPause(task.id)}
                    aria-label="暂停任务"
                  >
                    <Pause size={12} className="shrink-0" />
                    <span className="sr-only">暂停</span>
                  </Button>
                </ReadonlyGuard>
              )}
              {!isDone && (
                <ReadonlyGuard disabled={isReadonly}>
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => onCancel(task.id)}
                    aria-label="取消任务"
                  >
                    <Trash2 size={12} className="shrink-0" />
                    <span className="sr-only">取消</span>
                  </Button>
                </ReadonlyGuard>
              )}
              {isError && (
                <>
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => onViewLog(task.id)}
                    aria-label="查看日志"
                  >
                    <Eye size={12} className="shrink-0" />
                    <span className="sr-only">日志</span>
                  </Button>
                  <ReadonlyGuard disabled={isReadonly}>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => onDiscard(task.id)}
                      aria-label="丢弃任务"
                    >
                      <Trash2 size={12} className="shrink-0" />
                      <span className="sr-only">丢弃</span>
                    </Button>
                  </ReadonlyGuard>
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

TaskProgressPanel.displayName = 'TaskProgressPanel';
