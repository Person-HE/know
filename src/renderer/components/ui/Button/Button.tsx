import { forwardRef } from 'react';
import { cn } from '@/utils/cn';
import { Spinner } from '../Spinner/Spinner';
import type { ButtonProps } from './Button.types';

const variantStyles: Record<string, string> = {
  /* 洇墨按钮：细墨边 + 弥散阴影 + 渗透按压（墨渗开而非位移下压） */
  solid: [
    'bg-primary text-fg-on-solid border border-primary-600/40 shadow-sm ink-press',
    'hover:bg-primary-hover hover:shadow-md',
    'active:bg-primary-active active:translate-y-[0.5px]',
    'focus-visible:shadow-focus',
    'disabled:bg-surface-disabled disabled:text-text-disabled disabled:border-border-disabled disabled:scale-100 disabled:shadow-none',
  ].join(' '),
  outline: [
    'bg-paper-100 text-text border border-border shadow-sm ink-press',
    'hover:bg-paper-50 hover:border-border-strong hover:shadow',
    'active:bg-surface-active active:translate-y-[0.5px]',
    'focus-visible:border-primary focus-visible:shadow-focus',
    'disabled:bg-transparent disabled:text-text-disabled disabled:border-border-disabled disabled:shadow-none',
  ].join(' '),
  ghost: [
    'bg-transparent text-text-secondary border border-transparent ink-press',
    'hover:bg-surface-hover hover:text-text-primary',
    'active:bg-surface-active',
    'focus-visible:border-primary focus-visible:shadow-focus',
    'disabled:bg-transparent disabled:text-text-disabled disabled:border-transparent',
  ].join(' '),
  link: [
    'bg-transparent text-text-link border border-transparent font-medium',
    'hover:text-primary-active hover:underline decoration-[1.5px] underline-offset-4',
    'active:text-primary-active',
    'focus-visible:shadow-focus focus-visible:rounded-sm',
    'disabled:text-text-disabled disabled:decoration-transparent',
  ].join(' '),
  danger: [
    'bg-danger text-fg-on-solid border border-error-700/40 shadow-sm ink-press',
    'hover:bg-danger-hover hover:shadow-md',
    'active:bg-danger-active active:translate-y-[0.5px]',
    'focus-visible:shadow-focus-danger',
    'disabled:bg-surface-disabled disabled:text-text-disabled disabled:border-border-disabled disabled:scale-100 disabled:shadow-none',
  ].join(' '),
};

const sizeStyles: Record<string, string> = {
  xs: 'h-6 px-2 gap-1 text-button-xs rounded-sm min-w-12',
  sm: 'h-8 px-3 gap-1 text-button-sm rounded-sm min-w-16',
  md: 'h-10 px-4 gap-2 text-button rounded-md min-w-20',
  lg: 'h-12 px-5 gap-2 text-button-lg rounded-md min-w-24',
};

const iconSizeMap: Record<string, string> = {
  xs: 'h-3 w-3',
  sm: 'h-4 w-4',
  md: 'h-4 w-4',
  lg: 'h-5 w-5',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'solid',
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
    ref
  ) => {
    const isDisabled = (disabled ?? false) || isLoading;
    const isIconOnly = !children && (leadingIcon || trailingIcon);

    return (
      <button
        ref={ref}
        type={type}
        disabled={isDisabled}
        aria-busy={isLoading || undefined}
        className={cn(
          'inline-flex items-center justify-center font-semibold transition-all duration-fast ease-out',
          'focus-visible:outline-none',
          variantStyles[variant],
          sizeStyles[size],
          isFullWidth && 'w-full',
          isIconOnly && size === 'xs' && 'w-6',
          isIconOnly && size === 'sm' && 'w-8',
          isIconOnly && size === 'md' && 'w-10',
          isIconOnly && size === 'lg' && 'w-12',
          isLoading && 'opacity-85',
          className
        )}
        {...props}
      >
        {isLoading ? (
          <Spinner className={iconSizeMap[size]} />
        ) : leadingIcon ? (
          <span className={cn('shrink-0', iconSizeMap[size])}>{leadingIcon}</span>
        ) : null}
        {children && <span className="truncate">{children}</span>}
        {trailingIcon && !isLoading && (
          <span className={cn('shrink-0', iconSizeMap[size])}>{trailingIcon}</span>
        )}
      </button>
    );
  }
);

Button.displayName = 'Button';
