import { forwardRef } from 'react';
import type { ComponentPropsWithoutRef } from 'react';
import { cn } from '@/shared/utils/cn';

export interface TextareaProps extends ComponentPropsWithoutRef<'textarea'> {
  invalid?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, invalid, disabled, rows = 4, ...props }, ref) => {
    return (
      <textarea
        ref={ref}
        rows={rows}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        className={cn(
          'w-full rounded-lg border bg-surface px-3.5 py-3 shadow-paper-1',
          'text-body leading-relaxed text-text placeholder:text-text-muted',
          'transition-[border-color,box-shadow] duration-fast',
          'outline-none resize-y min-h-[88px]',
          invalid
            ? 'border-error focus:border-error focus:shadow-focus-danger'
            : 'border-border focus:border-primary focus:shadow-focus',
          disabled && 'bg-surface-disabled opacity-60 cursor-not-allowed',
          className,
        )}
        {...props}
      />
    );
  },
);

Textarea.displayName = 'Textarea';
