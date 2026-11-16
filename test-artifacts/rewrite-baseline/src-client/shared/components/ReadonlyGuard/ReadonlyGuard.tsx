import type { ReactNode } from 'react';
import { cn } from '@/shared/utils/cn';

export interface ReadonlyGuardProps {
  disabled: boolean;
  reason?: string | null;
  children: ReactNode;
  className?: string;
}

export function ReadonlyGuard({
  disabled,
  reason,
  children,
  className,
}: ReadonlyGuardProps) {
  if (!disabled) {
    return <>{children}</>;
  }

  return (
    <span
      className={cn('relative inline-flex', className)}
      tabIndex={0}
      aria-disabled="true"
      title={reason ?? '当前知识库为只读模式'}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none inline-flex cursor-not-allowed opacity-50"
      >
        {children}
      </span>
    </span>
  );
}

ReadonlyGuard.displayName = 'ReadonlyGuard';
