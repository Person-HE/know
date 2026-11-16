import type { ReactNode } from 'react';
import { cn } from '@/shared/utils/cn';

export interface PageHeaderProps {
  /** 栏目标签，编辑室的「第几版 / 哪一栏」 */
  eyebrow?: string;
  title: ReactNode;
  description?: ReactNode;
  /** 右侧操作区 */
  actions?: ReactNode;
  /** 标题下方的指标条 */
  metrics?: Array<{ label: string; value: ReactNode; hint?: string }>;
  /** 面包屑 */
  breadcrumb?: ReactNode;
  className?: string;
  /** 去掉底部墨线 */
  dividerless?: boolean;
}

/**
 * v2 · 统一页头（紧凑版）。
 * 所有 8 屏共用同一套标题层级、栏目标签、操作区对齐。
 * 2026-11 调整：去掉每次挂载的入场位移（会让人觉得「点了没反应」），
 * 指标从三张卡片压成一行读数，把高度还给下方主组件。
 */
export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  metrics,
  breadcrumb,
  className,
  dividerless = false,
}: PageHeaderProps) {
  return (
    <header
      className={cn(
        'relative z-10 shrink-0 bg-bg-secondary px-5 pt-3.5 pb-3',
        !dividerless && 'border-b border-border',
        className,
      )}
    >
      {breadcrumb && (
        <div className="mb-1 text-caption text-text-tertiary">{breadcrumb}</div>
      )}

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          {eyebrow && (
            <div className="editorial-label mb-1 text-caption">{eyebrow}</div>
          )}
          <h1 className="text-h3 font-semibold tracking-tight text-text">{title}</h1>
          {description && (
            <p className="mt-1 line-clamp-2 max-w-3xl text-caption leading-relaxed text-text-secondary">
              {description}
            </p>
          )}
        </div>
        {actions && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
        )}
      </div>

      {metrics && metrics.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-1">
          {metrics.map((m) => (
            <div key={m.label} className="flex min-w-0 items-baseline gap-1.5">
              <span className="shrink-0 text-caption text-text-tertiary">{m.label}</span>
              <span className="truncate text-body-sm font-semibold tabular-nums text-text">
                {m.value}
              </span>
              {m.hint && <span className="text-caption text-text-muted">{m.hint}</span>}
            </div>
          ))}
        </div>
      )}
    </header>
  );
}
