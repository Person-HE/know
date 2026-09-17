import { Sparkles, Copy, RotateCcw } from 'lucide-react';
import { cn } from '@/utils/cn';
import { Button } from '@/components/ui/Button/Button';
import { Spinner } from '@/components/ui/Spinner/Spinner';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';

export interface DistillCardProps {
  content: string | null;
  targetType: 'file' | 'folder';
  isDistilling: boolean;
  isReadonly?: boolean;
  /** 无可用蒸馏目标时禁用（如未选中任何文件/文件夹，缺陷 #12） */
  disabled?: boolean;
  onRedistill?: () => void;
  onCopy?: () => void;
}

export function DistillCard({
  content,
  targetType,
  isDistilling,
  isReadonly = false,
  disabled = false,
  onRedistill,
  onCopy,
}: DistillCardProps) {
  const title = targetType === 'file' ? '文件摘要' : '馆长寄语';
  const isDisabled = disabled || isReadonly;

  if (isDistilling) {
    return (
      <div className="rounded-lg border border-border bg-surface-raised p-4 shadow-sm">
        <div className="mb-3 flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-primary" />
          <span className="text-body font-medium text-text-primary">{title}</span>
        </div>
        <div className="space-y-2">
          <div className="h-4 w-3/4 animate-pulse rounded bg-skeleton-base" />
          <div className="h-4 w-1/2 animate-pulse rounded bg-skeleton-base" />
          <div className="h-4 w-2/3 animate-pulse rounded bg-skeleton-base" />
        </div>
      </div>
    );
  }

  if (!content) {
    return (
      <div className="rounded-lg border border-border bg-surface-raised p-4 shadow-sm">
        <EmptyState
          icon={<Sparkles className="h-6 w-6" />}
          title="尚未蒸馏"
          description={
            disabled ? '请先在左侧选择一个文件或文件夹' : '对选中文件进行智能蒸馏以生成摘要'
          }
          action={
            <Button
              size="sm"
              disabled={isDisabled}
              onClick={onRedistill}
            >
              智能蒸馏
            </Button>
          }
          className="py-6"
        />
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-border bg-surface-raised p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-primary" />
          <span className="text-body font-medium text-text-primary">{title}</span>
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="xs"
            onClick={onCopy}
            aria-label="复制"
          >
            <Copy className="h-4 w-4" />
          </Button>
          {!isDisabled && (
            <Button
              variant="ghost"
              size="xs"
              onClick={onRedistill}
              aria-label="重新蒸馏"
            >
              <RotateCcw className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>
      <div className="max-h-60 overflow-y-auto text-body-sm text-text-secondary">
        {content}
      </div>
    </div>
  );
}

DistillCard.displayName = 'DistillCard';
