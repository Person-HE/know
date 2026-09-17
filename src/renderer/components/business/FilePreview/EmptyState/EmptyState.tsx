import { AlertCircle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/Button/Button';
import { cn } from '@/utils/cn';
import type { ReactNode } from 'react';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center py-10 text-center',
        className
      )}
    >
      {icon && (
        <div className="mb-4 text-text-tertiary [&_svg]:h-8 [&_svg]:w-8">{icon}</div>
      )}
      <h3 className="text-h4 font-semibold text-text-primary">{title}</h3>
      {description && (
        <p className="mt-2 max-w-sm text-body-sm text-text-secondary">{description}</p>
      )}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}

EmptyState.displayName = 'EmptyState';
