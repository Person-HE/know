import type { ReactNode } from 'react';
import { cn } from '@/utils/cn';

export interface BadgeProps {
  variant?: 'default' | 'success' | 'warning' | 'error' | 'info';
  size?: 'sm' | 'md';
  children: ReactNode;
  className?: string;
}

const variantStyles: Record<string, string> = {
  default: 'bg-primary-100 text-primary-800 dark:bg-primary-100 dark:text-primary-300',
  success: 'bg-success-100 text-success-700 dark:bg-success-100 dark:text-success-300',
  warning: 'bg-warning-100 text-warning-700 dark:bg-warning-100 dark:text-warning-300',
  error: 'bg-error-100 text-error-700 dark:bg-error-100 dark:text-error-300',
  info: 'bg-info-100 text-info-700 dark:bg-info-100 dark:text-info-300',
};

const sizeStyles: Record<string, string> = {
  sm: 'text-caption px-1.5 py-0.5',
  md: 'text-body-sm px-2 py-0.5',
};

export function Badge({ variant = 'default', size = 'sm', children, className }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full font-medium',
        variantStyles[variant],
        sizeStyles[size],
        className
      )}
    >
      {children}
    </span>
  );
}

Badge.displayName = 'Badge';
