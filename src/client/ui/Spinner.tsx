import { cn } from '@/shared/utils/cn';

export interface SpinnerProps {
  className?: string;
  /** 无障碍标签；传 null 时标记 aria-hidden */
  label?: string | null;
}

export function Spinner({ className, label = null }: SpinnerProps) {
  return (
    <svg
      className={cn('animate-spin', className)}
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      role={label ? 'status' : undefined}
      aria-hidden={label ? undefined : true}
      aria-label={label ?? undefined}
    >
      <circle
        className="opacity-25"
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="4"
      />
      <path
        className="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
      />
    </svg>
  );
}

Spinner.displayName = 'Spinner';
