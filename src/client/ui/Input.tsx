import { forwardRef } from 'react';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { cn } from '@/shared/utils/cn';

export interface InputProps extends ComponentPropsWithoutRef<'input'> {
  leading?: ReactNode;
  trailing?: ReactNode;
  invalid?: boolean;
  wrapperClassName?: string;
}

/** v2 · 纸槽输入：温润描边 + 内高光 + 朱砂聚焦环，placeholder 也满足 AA */
export const Input = forwardRef<HTMLInputElement, InputProps>(
  (
    { className, wrapperClassName, leading, trailing, invalid, type = 'text', disabled, ...props },
    ref,
  ) => {
    return (
      <div
        className={cn(
          'flex h-10 w-full items-center gap-2.5 rounded-md border bg-surface px-3',
          'shadow-paper-1',
          'transition-[border-color,box-shadow,background-color] duration-fast ease-default',
          invalid
            ? 'border-error focus-within:border-error focus-within:shadow-focus-danger'
            : 'border-border focus-within:border-primary focus-within:shadow-focus',
          disabled && 'bg-surface-disabled opacity-60',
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
            'placeholder:text-text-muted',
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
