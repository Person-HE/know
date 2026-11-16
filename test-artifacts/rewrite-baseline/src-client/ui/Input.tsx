import { forwardRef } from 'react';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { cn } from '@/shared/utils/cn';

export interface InputProps extends ComponentPropsWithoutRef<'input'> {
  leading?: ReactNode;
  trailing?: ReactNode;
  invalid?: boolean;
  wrapperClassName?: string;
}

/** 冰缝输入槽：直角、内霜光、聚焦时熔痕描边 */
export const Input = forwardRef<HTMLInputElement, InputProps>(
  (
    { className, wrapperClassName, leading, trailing, invalid, type = 'text', disabled, ...props },
    ref,
  ) => {
    return (
      <div
        className={cn(
          'flex h-9 w-full items-center gap-2 rounded-sm border bg-surface px-2.5',
          'shadow-[0_1px_0_oklch(1_0_0/0.35)_inset]',
          'dark:shadow-[0_1px_0_oklch(1_0_0/0.04)_inset]',
          'transition-[border-color,box-shadow] duration-fast ease-feed',
          invalid
            ? 'border-error focus-within:shadow-focus-danger'
            : 'border-border focus-within:border-melt-400 focus-within:shadow-focus',
          disabled && 'bg-surface-disabled opacity-55',
          wrapperClassName,
        )}
      >
        {leading && (
          <span className="flex shrink-0 items-center text-text-tertiary" aria-hidden="true">
            {leading}
          </span>
        )}
        <input
          ref={ref}
          type={type}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          className={cn(
            'min-w-0 flex-1 bg-transparent text-body text-text',
            'placeholder:text-text-muted placeholder:tracking-wide',
            'outline-none disabled:cursor-not-allowed',
            className,
          )}
          {...props}
        />
        {trailing && (
          <span className="flex shrink-0 items-center text-text-tertiary" aria-hidden="true">
            {trailing}
          </span>
        )}
      </div>
    );
  },
);

Input.displayName = 'Input';
