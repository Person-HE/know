import { forwardRef } from 'react';
import type { ComponentPropsWithoutRef } from 'react';
import { cn } from '@/shared/utils/cn';

export interface ScrollAreaProps extends ComponentPropsWithoutRef<'div'> {
  /** 视口最大高度；不传则由外层约束 */
  maxHeight?: number | string;
}

/**
 * 可滚动区域：统一细滚动条 + 溢出裁剪。
 * 用法：外层 flex 约束高度，ScrollArea 填满并 overflow-auto。
 */
export const ScrollArea = forwardRef<HTMLDivElement, ScrollAreaProps>(
  ({ className, maxHeight, children, ...props }, ref) => {
    return (
      <div
        ref={ref}
        className={cn('min-h-0 overflow-auto kb-scrollbar-thin', className)}
        style={maxHeight != null ? { maxHeight } : undefined}
        {...props}
      >
        {children}
      </div>
    );
  },
);

ScrollArea.displayName = 'ScrollArea';
