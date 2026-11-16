import type { ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { cn } from '@/shared/utils/cn';

export interface EmptyStateStep {
  label: string;
  hint?: string;
}

export interface EmptyStateProps {
  title: string;
  description?: string;
  action?: ReactNode;
  icon?: ReactNode;
  className?: string;
  /** 引导步骤：把空态从「什么都没有」变成「下一步做什么」 */
  steps?: EmptyStateStep[];
  /** 紧凑模式：塞在侧栏 / 小面板里 */
  compact?: boolean;
  /** 顶部栏目标签，编辑室的栏目感 */
  eyebrow?: string;
}

/**
 * v2 · 空态不再是「一片白 + 两行小字」
 * 纸卡 + 印章式图标 + 衬线标题 + 可选引导清单，给出状态锚点与下一步。
 */
export function EmptyState({
  title,
  description,
  action,
  icon,
  className,
  steps,
  compact = false,
  eyebrow,
}: EmptyStateProps) {
  const reduce = useReducedMotion();

  return (
    <motion.div
      initial={reduce ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.32, ease: [0.25, 0.8, 0.25, 1] }}
      className={cn(
        'flex flex-col items-center justify-center text-center',
        compact ? 'min-h-[140px] gap-2 px-4 py-6' : 'min-h-[240px] gap-4 px-8 py-10',
        className,
      )}
    >
      {eyebrow && (
        <span className="editorial-label text-caption text-text-tertiary">{eyebrow}</span>
      )}

      {icon && (
        <div
          className={cn(
            'flex items-center justify-center rounded-2xl border border-border',
            'paper-raised text-primary shadow-paper-2',
            compact ? 'h-11 w-11' : 'h-16 w-16',
          )}
        >
          <span className={compact ? 'h-5 w-5' : 'h-7 w-7'}>{icon}</span>
        </div>
      )}

      <div className="flex max-w-md flex-col gap-2">
        <h3
          className={cn(
            'font-semibold text-text',
            compact ? 'text-body' : 'text-h3',
          )}
        >
          {title}
        </h3>
        {description && (
          <p className="text-body-sm leading-relaxed text-text-secondary">{description}</p>
        )}
      </div>

      {steps && steps.length > 0 && (
        <ol className="mt-1 flex w-full max-w-sm flex-col gap-2 text-left">
          {steps.map((s, i) => (
            <li
              key={s.label}
              className="paper-inset flex items-start gap-3 rounded-lg px-3 py-2.5"
            >
              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary-50 text-caption font-semibold text-primary-700 tabular-nums">
                {i + 1}
              </span>
              <span className="min-w-0">
                <span className="block text-body-sm font-medium text-text">{s.label}</span>
                {s.hint && <span className="block text-caption text-text-tertiary">{s.hint}</span>}
              </span>
            </li>
          ))}
        </ol>
      )}

      {action && <div className="mt-1 flex flex-wrap items-center justify-center gap-2">{action}</div>}
    </motion.div>
  );
}
