import { forwardRef } from 'react';
import type { ComponentPropsWithoutRef } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/shared/utils/cn';

export interface SelectProps extends ComponentPropsWithoutRef<'select'> {
  invalid?: boolean;
  placeholder?: string;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(
  ({ className, invalid, disabled, placeholder, children, ...props }, ref) => {
    return (
      <div
        className={cn(
          'relative flex h-10 w-full items-center rounded-md border bg-surface',
          'transition-colors duration-fast',
          invalid
            ? 'border-error focus-within:shadow-focus-danger'
            : 'border-border focus-within:border-primary focus-within:shadow-focus',
          disabled && 'bg-surface-disabled opacity-55',
        )}
      >
        <select
          ref={ref}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          className={cn(
            'h-full w-full appearance-none bg-transparent pl-3 pr-9',
            'text-body text-text',
            'outline-none disabled:cursor-not-allowed',
            className,
          )}
          {...props}
        >
          {placeholder != null && (
            <option value="" disabled>
              {placeholder}
            </option>
          )}
          {children}
        </select>
        <ChevronDown
          className="pointer-events-none absolute right-3 h-4 w-4 text-text-tertiary"
          aria-hidden="true"
        />
      </div>
    );
  },
);

Select.displayName = 'Select';
