import { cn } from '@/utils/cn';

export interface ProgressBarProps {
  value?: number | null;
  status?: 'running' | 'paused' | 'error' | 'completed';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const sizeStyles: Record<string, string> = {
  sm: 'h-1',
  md: 'h-2',
  lg: 'h-3',
};

const statusColorMap: Record<string, string> = {
  running: 'bg-primary',
  paused: 'bg-warning',
  error: 'bg-danger',
  completed: 'bg-success',
};

export function ProgressBar({
  value = 0,
  status = 'running',
  size = 'sm',
  className,
}: ProgressBarProps) {
  const percentage = value != null ? Math.min(100, Math.max(0, value)) : null;

  return (
    <div
      className={cn(
        'w-full overflow-hidden rounded-full bg-primary-100 dark:bg-primary-100/20',
        sizeStyles[size],
        className
      )}
      role="progressbar"
      aria-valuenow={percentage ?? undefined}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className={cn(
          'h-full rounded-full transition-all duration-slow ease-out',
          statusColorMap[status],
          percentage === null && 'animate-pulse'
        )}
        style={
          percentage != null
            ? { width: `${percentage}%` }
            : { width: '100%' }
        }
      />
    </div>
  );
}

ProgressBar.displayName = 'ProgressBar';
