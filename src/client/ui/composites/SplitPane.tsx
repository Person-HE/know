import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { cn } from '@/shared/utils/cn';

export interface SplitPaneProps {
  left: ReactNode;
  right: ReactNode;
  /** 初始左栏宽度 px */
  initialLeft?: number;
  minLeft?: number;
  maxLeft?: number;
  /** 左右方向（垂直分栏） */
  vertical?: boolean;
  /** 拖拽手柄是否可见 */
  showHandle?: boolean;
  className?: string;
  leftClassName?: string;
  rightClassName?: string;
  /** 宽度变化回调，便于持久化 */
  onResize?: (leftWidth: number) => void;
}

/**
 * v2 · 可拖拽分栏。用 pointer 事件 + setPointerCapture，
 * 拖动期间禁用选择与指针命中，避免文本误选与 iframe 吞事件。
 */
export function SplitPane({
  left,
  right,
  initialLeft = 280,
  minLeft = 200,
  maxLeft = 560,
  vertical = false,
  showHandle = true,
  className,
  leftClassName,
  rightClassName,
  onResize,
}: SplitPaneProps) {
  const [size, setSize] = useState(initialLeft);
  const [dragging, setDragging] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const sizeRef = useRef(size);
  sizeRef.current = size;

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    setDragging(true);
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const raw = vertical ? e.clientY - rect.top : e.clientX - rect.left;
      const next = Math.max(minLeft, Math.min(maxLeft, raw));
      setSize(next);
      onResize?.(next);
    };
    const onUp = () => setDragging(false);
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = vertical ? 'row-resize' : 'col-resize';
    document.body.style.userSelect = 'none';
    return () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
    };
  }, [dragging, minLeft, maxLeft, vertical, onResize]);

  return (
    <div
      ref={containerRef}
      className={cn(
        'flex min-h-0 min-w-0 flex-1 overflow-hidden',
        vertical ? 'flex-col' : 'flex-row',
        dragging && 'select-none',
        className,
      )}
    >
      <div
        style={vertical ? { height: size } : { width: size }}
        className={cn('min-h-0 min-w-0 shrink-0 overflow-hidden', leftClassName)}
      >
        {left}
      </div>

      <div
        role="separator"
        aria-orientation={vertical ? 'horizontal' : 'vertical'}
        aria-valuenow={sizeRef.current}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 40 : 12;
          if (vertical ? e.key === 'ArrowDown' : e.key === 'ArrowRight') {
            setSize((v) => Math.min(maxLeft, v + step));
          } else if (vertical ? e.key === 'ArrowUp' : e.key === 'ArrowLeft') {
            setSize((v) => Math.max(minLeft, v - step));
          }
        }}
        className={cn(
          'group relative shrink-0 bg-bg-tertiary transition-colors duration-fast',
          'hover:bg-primary-100 focus-visible:shadow-focus focus-visible:outline-none',
          vertical ? 'h-px w-full cursor-row-resize' : 'w-px cursor-col-resize',
          dragging && 'bg-primary/40',
        )}
      >
        {/* 加宽命中区，视觉仍是 1px 墨线 */}
        <span
          className={cn(
            'absolute',
            vertical ? 'inset-x-0 -top-1.5 h-3' : '-left-1.5 inset-y-0 w-3',
          )}
        />
        {showHandle && (
          <span
            className={cn(
              'pointer-events-none absolute rounded-full bg-border-strong/60',
              'opacity-0 transition-opacity duration-fast group-hover:opacity-100',
              vertical
                ? 'left-1/2 top-1/2 h-0.5 w-8 -translate-x-1/2 -translate-y-1/2'
                : 'left-1/2 top-1/2 h-8 w-0.5 -translate-x-1/2 -translate-y-1/2',
            )}
          />
        )}
      </div>

      <div className={cn('min-h-0 min-w-0 flex-1 overflow-hidden', rightClassName)}>
        {right}
      </div>
    </div>
  );
}
