import { useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/shared/utils/cn';

export interface PanelProps {
  title?: ReactNode;
  eyebrow?: string;
  description?: ReactNode;
  /** 标题右侧工具区 */
  toolbar?: ReactNode;
  /** 面板底部（分页 / 汇总） */
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  /** 内容区是否去掉内边距（表格 / 画布用） */
  flush?: boolean;
  /** 可折叠 */
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  /** 强调左缘朱砂 */
  accent?: boolean;
  /** 浮层 elevation */
  elevated?: boolean;
}

/** v2 · 纸面板：统一标题区 / 工具区 / 内容区 / 底栏与三层 elevation */
export function Panel({
  title,
  eyebrow,
  description,
  toolbar,
  footer,
  children,
  className,
  bodyClassName,
  flush = false,
  collapsible = false,
  defaultCollapsed = false,
  accent = false,
  elevated = false,
}: PanelProps) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const hasHead = Boolean(title || eyebrow || toolbar || description);

  return (
    <section
      className={cn(
        elevated ? 'paper-float' : 'paper-card',
        'flex min-h-0 flex-col overflow-hidden',
        accent && 'border-l-[3px] border-l-primary',
        className,
      )}
    >
      {hasHead && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-divider px-4 py-3">
          <div className="min-w-0">
            {eyebrow && <div className="editorial-label mb-1 text-caption">{eyebrow}</div>}
            {title && (
              <div className="flex items-center gap-2">
                {collapsible && (
                  <button
                    type="button"
                    onClick={() => setCollapsed((v) => !v)}
                    aria-expanded={!collapsed}
                    aria-label={collapsed ? '展开面板' : '折叠面板'}
                    className="pressable -ml-1 rounded-md p-1 text-text-tertiary hover:bg-surface-hover hover:text-text"
                  >
                    <ChevronDown
                      className={cn('h-4 w-4 transition-transform duration-fast', collapsed && '-rotate-90')}
                    />
                  </button>
                )}
                <h3 className="text-h4 font-semibold text-text">{title}</h3>
              </div>
            )}
            {description && (
              <p className="mt-1 text-caption leading-relaxed text-text-tertiary">{description}</p>
            )}
          </div>
          {toolbar && <div className="flex shrink-0 items-center gap-2">{toolbar}</div>}
        </div>
      )}

      {!collapsed && (
        <div
          className={cn(
            'kb-scrollbar-thin min-h-0 flex-1',
            flush ? 'overflow-hidden' : 'overflow-auto px-4 py-4',
            bodyClassName,
          )}
        >
          {children}
        </div>
      )}

      {!collapsed && footer && (
        <div className="shrink-0 border-t border-divider bg-bg-subtle px-4 py-2.5">
          {footer}
        </div>
      )}
    </section>
  );
}
