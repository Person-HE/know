import { cn } from '@/shared/utils/cn';
import type { ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'error' | 'info' | 'melt';

const TONES: Record<BadgeTone, string> = {
  neutral: 'bg-ice-200 text-text-secondary border-border',
  success: 'bg-success-100 text-success-700 border-success-200',
  warning: 'bg-warning-100 text-warning-800 border-warning-200',
  error: 'bg-error-100 text-error-700 border-error-200',
  info: 'bg-info-100 text-info-700 border-info-200',
  melt: 'bg-melt-100 text-melt-800 border-melt-200',
};

export function Badge({
  tone = 'neutral',
  children,
  className,
}: {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-sm border px-1.5 py-0.5 text-caption leading-none',
        TONES[tone],
        className
      )}
    >
      {children}
    </span>
  );
}
