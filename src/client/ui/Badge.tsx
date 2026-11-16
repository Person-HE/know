import { cn } from '@/shared/utils/cn';
import type { ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'error' | 'info' | 'melt';

/** v2 · 状态印章：浅纸底 + 深墨字，文字态同样 ≥ 4.5:1 */
const TONES: Record<BadgeTone, string> = {
  neutral: 'bg-bg-tertiary text-text-secondary border-border',
  success: 'bg-success-50 text-success-700 border-success-200',
  warning: 'bg-warning-50 text-warning-800 border-warning-200',
  error:   'bg-error-50 text-error-700 border-error-200',
  info:    'bg-info-50 text-info-700 border-info-200',
  melt:    'bg-primary-50 text-primary-800 border-primary-200',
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
        'inline-flex items-center gap-1 rounded-md border px-2 py-0.5',
        'text-caption font-medium leading-5 tracking-wide',
        TONES[tone],
        className
      )}
    >
      {children}
    </span>
  );
}
