import { forwardRef } from 'react';
import type { ComponentPropsWithoutRef } from 'react';
import { cn } from '@/shared/utils/cn';

export interface ToggleProps
  extends Omit<ComponentPropsWithoutRef<'button'>, 'onChange' | 'type' | 'children'> {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  className?: string;
}

/** 冰芯开关：冷态→融态的相变 */
export const Toggle = forwardRef<HTMLButtonElement, ToggleProps>(
  ({ checked, onChange, disabled, label, className, ...props }, ref) => {
    return (
      <button
        ref={ref}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn('inline-flex items-center gap-2', className)}
        {...props}
      >
        <span
          className={cn(
            'relative h-5 w-9 rounded-full border transition-colors duration-fast',
            checked ? 'border-primary bg-primary' : 'border-border bg-ice-200',
            disabled && 'opacity-55',
          )}
        >
          <span
            className={cn(
              'absolute top-0.5 h-3.5 w-3.5 rounded-full bg-surface-raised shadow-sm transition-transform duration-fast ease-out',
              checked ? 'translate-x-[18px]' : 'translate-x-0.5',
              checked && 'bg-fg-on-solid',
            )}
          />
        </span>
        {label && <span className="text-body-sm text-text-secondary">{label}</span>}
      </button>
    );
  },
);

Toggle.displayName = 'Toggle';
