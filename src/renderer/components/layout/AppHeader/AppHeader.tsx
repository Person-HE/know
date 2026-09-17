import type { ReactNode } from 'react';
import { cn } from '@/utils/cn';

export interface AppHeaderProps {
  children?: ReactNode;
  className?: string;
}

export function AppHeader({ children, className }: AppHeaderProps) {
  return (
    <header
      className={cn(
        'flex h-16 shrink-0 items-center border-b border-border bg-surface bone-line lantern-paper px-6',
        'z-sticky',
        className
      )}
    >
      {children}
    </header>
  );
}

AppHeader.displayName = 'AppHeader';
