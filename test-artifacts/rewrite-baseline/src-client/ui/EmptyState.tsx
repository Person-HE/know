import type { ReactNode } from 'react';
import { cn } from '@/shared/utils/cn';

export function EmptyState({
  title,
  description,
  action,
  icon,
  className,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex h-full min-h-[200px] flex-col items-center justify-center gap-3 px-6 text-center',
        className
      )}
    >
      {icon && <div className="text-text-muted">{icon}</div>}
      <h3 className="text-h4 text-text-secondary">{title}</h3>
      {description && <p className="max-w-sm text-body-sm text-text-tertiary">{description}</p>}
      {action}
    </div>
  );
}
