import type { ReactNode } from 'react';
import { cn } from '@/utils/cn';

export interface AppSidebarProps {
  children?: ReactNode;
  width?: number;
  isCollapsed?: boolean;
  className?: string;
}

export function AppSidebar({
  children,
  width = 280,
  isCollapsed = false,
  className,
}: AppSidebarProps) {
  return (
    <aside
      className={cn(
        'flex shrink-0 flex-col border-r border-border bg-bg-subtle bone-line',
        'overflow-hidden transition-[width] duration-normal ease-out lantern-paper',
        className
      )}
      style={{ width: isCollapsed ? 48 : width }}
    >
      {children}
    </aside>
  );
}

AppSidebar.displayName = 'AppSidebar';
