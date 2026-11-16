import { cn } from '@/shared/utils/cn';

export function ProgressBar({
  value,
  indeterminate,
  error,
  className,
}: {
  value?: number;
  indeterminate?: boolean;
  error?: boolean;
  className?: string;
}) {
  const pct = Math.max(0, Math.min(100, value ?? 0));
  return (
    <div
      className={cn('h-1 w-full overflow-hidden rounded-full bg-ice-200', className)}
      role="progressbar"
      aria-valuenow={indeterminate ? undefined : pct}
    >
      <div
        className={cn(
          'h-full transition-[width] duration-mid ease-feed',
          error ? 'bg-error' : 'bg-melt-500',
          indeterminate && 'w-1/3 animate-pulse'
        )}
        style={indeterminate ? undefined : { width: `${pct}%` }}
      />
    </div>
  );
}
