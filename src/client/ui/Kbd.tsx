import type { ReactNode } from 'react';
import { cn } from '@/shared/utils/cn';

export interface KbdProps {
  children: ReactNode;
  className?: string;
}

/** 键盘按键提示：⌘K / Esc / ↵ */
export function Kbd({ children, className }: KbdProps) {
  return (
    <kbd
      className={cn(
        'inline-flex min-w-[1.25em] items-center justify-center',
        'rounded-sm border border-border bg-surface px-1.5 py-0.5',
        'font-mono text-[10px] leading-none text-text-tertiary',
        'shadow-sm',
        className,
      )}
    >
      {children}
    </kbd>
  );
}

Kbd.displayName = 'Kbd';
