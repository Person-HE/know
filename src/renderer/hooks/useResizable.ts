import { useState, useCallback, useRef, useEffect } from 'react';

interface ResizableOptions {
  initial: number;
  min?: number;
  max?: number;
  axis: 'x' | 'y';
  /** 拖拽方向：1 表示正向（向右/向下增大），-1 表示反向 */
  direction?: 1 | -1;
}

interface ResizableState {
  size: number;
  isDragging: boolean;
  handleProps: {
    onMouseDown: (e: React.MouseEvent) => void;
    onDoubleClick: () => void;
    role: 'separator';
    'aria-orientation': 'vertical' | 'horizontal';
    'aria-label': string;
  };
}

/**
 * 桌面端面板拖拽调整大小 hook
 * 用法：把 handleProps 绑到分割条上，size 绑到面板 width/height
 */
export function useResizable(options: ResizableOptions): ResizableState {
  const { initial, min = 200, max = 600, axis, direction = 1 } = options;
  const [size, setSize] = useState(() => {
    // 尝试从 localStorage 恢复上次的宽度
    const key = `kb:panel-size:${axis}`;
    const saved = typeof window !== 'undefined' ? localStorage.getItem(key) : null;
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
    (e: React.MouseEvent) => {
      e.preventDefault();
      startPosRef.current = axis === 'x' ? e.clientX : e.clientY;
      startSizeRef.current = size;
      setIsDragging(true);
    },
    [axis, size]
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
      // 持久化
      localStorage.setItem(`kb:panel-size:${axis}`, String(startSizeRef.current));
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    // 拖拽时禁用文本选择，提升体验
    document.body.style.userSelect = 'none';
    document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize';

    return () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };
  }, [isDragging, axis, direction, min, max]);

  const onDoubleClick = useCallback(() => {
    // 双击重置为初始宽度
    setSize(initial);
    localStorage.setItem(`kb:panel-size:${axis}`, String(initial));
  }, [initial, axis]);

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
