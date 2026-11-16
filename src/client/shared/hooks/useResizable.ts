import { useState, useCallback, useRef, useEffect } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';

export interface ResizableOptions {
  initial: number;
  min?: number;
  max?: number;
  axis: 'x' | 'y';
  /** 拖拽方向：1 表示正向（向右/向下增大），-1 表示反向 */
  direction?: 1 | -1;
  /** localStorage 键前缀，避免左右面板互相覆盖 */
  storageKey?: string;
}

export interface ResizableHandleProps {
  onMouseDown: (e: ReactMouseEvent) => void;
  onDoubleClick: () => void;
  role: 'separator';
  'aria-orientation': 'vertical' | 'horizontal';
  'aria-label': string;
}

export interface ResizableState {
  size: number;
  isDragging: boolean;
  handleProps: ResizableHandleProps;
}

/** 桌面端面板拖拽调整大小 hook */
export function useResizable(options: ResizableOptions): ResizableState {
  const { initial, min = 200, max = 600, axis, direction = 1, storageKey } = options;
  const persistKey = storageKey ?? `kb:panel-size:${axis}`;

  const [size, setSize] = useState(() => {
    const saved = typeof window !== 'undefined' ? localStorage.getItem(persistKey) : null;
    if (saved) {
      const n = parseInt(saved, 10);
      if (!Number.isNaN(n) && n >= min && n <= max) return n;
    }
    return initial;
  });
  const [isDragging, setIsDragging] = useState(false);
  const startPosRef = useRef(0);
  const startSizeRef = useRef(initial);

  const onMouseDown = useCallback(
    (e: ReactMouseEvent) => {
      e.preventDefault();
      startPosRef.current = axis === 'x' ? e.clientX : e.clientY;
      startSizeRef.current = size;
      setIsDragging(true);
    },
    [axis, size],
  );

  useEffect(() => {
    if (!isDragging) return;

    const onMouseMove = (e: MouseEvent) => {
      const delta = axis === 'x' ? e.clientX - startPosRef.current : e.clientY - startPosRef.current;
      const next = Math.min(max, Math.max(min, startSizeRef.current + delta * direction));
      setSize(next);
    };

    const onMouseUp = () => {
      setIsDragging(false);
      localStorage.setItem(persistKey, String(startSizeRef.current));
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize';

    return () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };
  }, [isDragging, axis, direction, min, max, persistKey]);

  const onDoubleClick = useCallback(() => {
    setSize(initial);
    localStorage.setItem(persistKey, String(initial));
  }, [initial, persistKey]);

  return {
    size,
    isDragging,
    handleProps: {
      onMouseDown,
      onDoubleClick,
      role: 'separator',
      'aria-orientation': axis === 'x' ? 'vertical' : 'horizontal',
      'aria-label': '拖拽调整面板宽度',
    },
  };
}
