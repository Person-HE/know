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
 * v2 · 编辑室按钮
 * - primary 实底朱砂 + 浅色字（对比度实测 4.55:1，见 contrast-v2.json）
 * - 所有变体共用 pressable 的 hover/active 反馈与可见 focus 环
 * - 高度、圆角、字号按 8pt 网格统一
 */
const variantStyles: Record<ButtonVariant, string> = {
  primary: [
    'bg-primary text-fg-on-solid font-medium',
    'border border-primary-active/40',
    'shadow-paper-1',
    'hover:bg-primary-hover hover:shadow-paper-2',
    'active:bg-primary-active active:translate-y-px active:shadow-sm',
    'disabled:bg-surface-disabled disabled:text-text-disabled disabled:border-border-disabled disabled:shadow-none disabled:translate-y-0',
  ].join(' '),
  secondary: [
    'paper-card text-text font-medium',
    'hover:border-border-secondary hover:text-primary hover:shadow-paper-2',
    'active:bg-surface-active',
    'disabled:bg-transparent disabled:text-text-disabled disabled:border-border-disabled disabled:shadow-none',
  ].join(' '),
  frost: [
    'bg-bg-tertiary text-text-secondary border border-border',
    'shadow-[inset_0_1px_2px_oklch(0.32_0.025_60/0.07)]',
    'hover:bg-surface-hover hover:text-text hover:border-border-secondary',
    'active:bg-surface-active',
  ].join(' '),
  ghost: [
    'bg-transparent text-text-secondary border border-transparent',
    'hover:bg-surface-hover hover:text-text',
    'active:bg-surface-active',
    'disabled:text-text-disabled',
  ].join(' '),
  danger: [
    'bg-error text-fg-on-solid font-medium border border-error-700/40',
    'shadow-paper-1',
    'hover:bg-error-600 hover:shadow-paper-2',
    'active:bg-error-700 active:translate-y-px',
    'disabled:bg-surface-disabled disabled:text-text-disabled disabled:shadow-none',
  ].join(' '),
};

const sizeStyles: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 gap-1.5 text-button-sm rounded-md min-w-16',
  md: 'h-9 px-4 gap-2 text-button rounded-md min-w-20',
  lg: 'h-11 px-5 gap-2 text-button-lg rounded-lg min-w-24',
};

const iconSizeMap: Record<ButtonSize, string> = {
  sm: 'h-3.5 w-3.5',
  md: 'h-4 w-4',
  lg: 'h-[18px] w-[18px]',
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
          'inline-flex select-none items-center justify-center pressable',
          'focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2',
          'focus-visible:outline-primary focus-visible:shadow-focus',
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
          /* 单行排布：图标（若误放进 children）与文字必须同一行，禁止被 Preflight
             的 svg{display:block} 顶成两行；超长文字截断而不是换行撑破按钮 */
          <span className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap [&>svg]:shrink-0">
            {children}
          </span>
        )}
        {!isLoading && trailingIcon && (
          <span className={cn(iconCls, 'shrink-0 [&>svg]:h-full [&>svg]:w-full')}>{trailingIcon}</span>
        )}
      </button>
    );
  },
);

Button.displayName = 'Button';
