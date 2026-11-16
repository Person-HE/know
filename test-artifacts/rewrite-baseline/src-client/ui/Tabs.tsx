import { useCallback, useId, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { cn } from '@/shared/utils/cn';

export interface TabItem {
  id: string;
  label: ReactNode;
  badge?: ReactNode;
  disabled?: boolean;
  content?: ReactNode;
}

export interface TabsProps {
  items?: TabItem[];
  /** 兼容旧 API：简化 tab 列表 */
  tabs?: Array<{ id: string; label: string; badge?: ReactNode }>;
  value: string;
  onChange: (id: string) => void;
  className?: string;
  renderPanel?: boolean;
}

export function Tabs({
  items,
  tabs,
  value,
  onChange,
  className,
  renderPanel = true,
}: TabsProps) {
  const baseId = useId();
  const listRef = useRef<HTMLDivElement>(null);

  // 统一 items / tabs 两种入参
  const normalized: TabItem[] = items ?? (tabs ?? []).map((t) => ({ ...t }));

  const select = useCallback(
    (id: string) => {
      onChange(id);
    },
    [onChange],
  );

  const onKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      const enabled = normalized.filter((i) => !i.disabled);
      const idx = enabled.findIndex((i) => i.id === value);
      if (idx < 0) return;

      let nextIdx = idx;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        nextIdx = (idx + 1) % enabled.length;
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        nextIdx = (idx - 1 + enabled.length) % enabled.length;
      } else if (e.key === 'Home') {
        e.preventDefault();
        nextIdx = 0;
      } else if (e.key === 'End') {
        e.preventDefault();
        nextIdx = enabled.length - 1;
      } else {
        return;
      }
      select(enabled[nextIdx].id);
      requestAnimationFrame(() => {
        listRef.current
          ?.querySelector<HTMLElement>(`[data-tab-id="${enabled[nextIdx].id}"]`)
          ?.focus();
      });
    },
    [normalized, value, select],
  );

  const active = normalized.find((i) => i.id === value);

  return (
    <div className={cn('flex flex-col', className)}>
      <div
        ref={listRef}
        role="tablist"
        onKeyDown={onKeyDown}
        className="flex items-center gap-1 border-b border-divider"
      >
        {normalized.map((item) => {
          const isActive = item.id === value;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              data-tab-id={item.id}
              id={`${baseId}-tab-${item.id}`}
              aria-selected={isActive}
              aria-controls={renderPanel && item.content != null ? `${baseId}-panel-${item.id}` : undefined}
              tabIndex={isActive ? 0 : -1}
              disabled={item.disabled}
              onClick={() => select(item.id)}
              className={cn(
                'relative -mb-px px-3 py-2 text-body-sm font-medium transition-colors duration-fast',
                'border-b-2 border-transparent',
                isActive
                  ? 'border-primary text-primary'
                  : 'text-text-tertiary hover:text-text-secondary',
                item.disabled && 'opacity-55',
              )}
            >
              {item.label}
              {item.badge}
            </button>
          );
        })}
      </div>
      {renderPanel && active?.content != null && (
        <div
          role="tabpanel"
          id={`${baseId}-panel-${active.id}`}
          aria-labelledby={`${baseId}-tab-${active.id}`}
          tabIndex={0}
          className="outline-none"
        >
          {active.content}
        </div>
      )}
    </div>
  );
}

Tabs.displayName = 'Tabs';

/** 非受控 Tabs 状态 hook */
export function useTabs(initial: string) {
  return useState(initial);
}
