import { forwardRef } from 'react';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { cn } from '@/shared/utils/cn';
import { Spinner } from './Spinner';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'frost';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps
  extends Omit<ComponentPropsWithoutRef<'button'>, 'color' | 'children'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  isLoading?: boolean;
  isFullWidth?: boolean;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
  children?: ReactNode;
}

/**
 * 形态语言（冻融）：
 * - 小半径 2px，几乎直角——刀路诚实
 * - primary = 解冻熔痕（琥珀实底 + 内高光）
 * - secondary/frost = 冰板（内描边霜缝）
 * - 禁用 = 封冻
 */
const variantStyles: Record<ButtonVariant, string> = {
  primary: [
    'bg-melt-500 text-[oklch(0.18_0.03_80)] font-medium',
    'border border-melt-600/50',
    'shadow-[0_1px_0_oklch(1_0_0/0.25)_inset,0_1px_2px_oklch(0.2_0.02_218/0.12)]',
    'hover:bg-melt-400 hover:shadow-[0_1px_0_oklch(1_0_0/0.3)_inset,0_2px_6px_oklch(0.72_0.13_75/0.35)]',
    'active:bg-melt-600 active:translate-y-px',
    'focus-visible:shadow-focus',
    'disabled:bg-ice-300 disabled:text-text-disabled disabled:border-border-disabled disabled:shadow-none disabled:translate-y-0',
  ].join(' '),
  secondary: [
    'bg-surface text-text border border-border',
    'shadow-[0_1px_0_oklch(1_0_0/0.45)_inset]',
    'dark:shadow-[0_1px_0_oklch(1_0_0/0.05)_inset]',
    'hover:border-melt-400/60 hover:text-melt-800 dark:hover:text-melt-300',
    'active:bg-surface-active',
    'focus-visible:border-melt-400 focus-visible:shadow-focus',
    'disabled:bg-transparent disabled:text-text-disabled disabled:border-border-disabled',
  ].join(' '),
  frost: [
    'bg-ice-100/80 dark:bg-ice-200/30 text-text-secondary',
    'border border-seam',
    'shadow-[0_0_0_1px_oklch(1_0_0/0.2)_inset]',
    'hover:bg-ice-50 hover:text-text',
    'active:bg-ice-200',
    'focus-visible:shadow-focus',
    'disabled:opacity-50',
  ].join(' '),
  ghost: [
    'bg-transparent text-text-secondary border border-transparent',
    'hover:bg-ice-200/50 hover:text-text',
    'active:bg-ice-300/50',
    'focus-visible:shadow-focus',
    'disabled:text-text-disabled',
  ].join(' '),
  danger: [
    'bg-error text-fg-on-solid border border-error-700/40',
    'shadow-[0_1px_0_oklch(1_0_0/0.15)_inset]',
    'hover:bg-error-600',
    'active:bg-error-700',
    'focus-visible:shadow-focus-danger',
    'disabled:bg-surface-disabled disabled:text-text-disabled',
  ].join(' '),
};

const sizeStyles: Record<ButtonSize, string> = {
  sm: 'h-7 px-2.5 gap-1 text-button-sm rounded-sm min-w-14 tracking-wide',
  md: 'h-9 px-3.5 gap-1.5 text-button rounded-sm min-w-20 tracking-wide',
  lg: 'h-11 px-5 gap-2 text-button-lg rounded-sm min-w-24 tracking-wide',
};

const iconSizeMap: Record<ButtonSize, string> = {
  sm: 'h-3.5 w-3.5',
  md: 'h-4 w-4',
  lg: 'h-4.5 w-4.5',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'primary',
      size = 'md',
      isLoading = false,
      isFullWidth = false,
      leadingIcon,
      trailingIcon,
      children,
      className,
      disabled,
      type = 'button',
      ...props
    },
    ref,
  ) => {
    const isDisabled = disabled || isLoading;
    const iconCls = iconSizeMap[size];

    return (
      <button
        ref={ref}
        type={type}
        disabled={isDisabled}
        className={cn(
          'inline-flex select-none items-center justify-center',
          'transition-[background-color,border-color,box-shadow,transform] duration-fast ease-feed',
          'focus:outline-none',
          variantStyles[variant],
          sizeStyles[size],
          isFullWidth && 'w-full',
          className,
        )}
        {...props}
      >
        {isLoading ? (
          <Spinner className={cn(iconCls, 'shrink-0')} />
        ) : (
          leadingIcon && <span className={cn(iconCls, 'shrink-0 [&>svg]:h-full [&>svg]:w-full')}>{leadingIcon}</span>
        )}
        {children != null && children !== '' && (
          <span className="truncate">{children}</span>
        )}
        {!isLoading && trailingIcon && (
          <span className={cn(iconCls, 'shrink-0 [&>svg]:h-full [&>svg]:w-full')}>{trailingIcon}</span>
        )}
      </button>
    );
  },
);

Button.displayName = 'Button';
