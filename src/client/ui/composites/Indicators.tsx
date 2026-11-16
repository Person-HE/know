import type { ReactNode } from 'react';
import { cn } from '@/shared/utils/cn';

/* ── StatusPill · 带状态点的胶囊 ─────────────────────────────────── */
export type StatusTone = 'idle' | 'running' | 'done' | 'error' | 'neutral';

const STATUS: Record<StatusTone, { label: string; dot: string; cls: string }> = {
  idle:    { label: '待处理', dot: 'bg-text-muted',   cls: 'bg-bg-tertiary text-text-secondary border-border' },
  running: { label: '进行中', dot: 'bg-primary',      cls: 'bg-primary-50 text-primary-800 border-primary-200' },
  done:    { label: '已完成', dot: 'bg-success',      cls: 'bg-success-50 text-success-700 border-success-200' },
  error:   { label: '失败',   dot: 'bg-error',        cls: 'bg-error-50 text-error-700 border-error-200' },
  neutral: { label: '未开始', dot: 'bg-border-strong',cls: 'bg-surface text-text-tertiary border-border' },
};

export function StatusPill({
  tone = 'neutral',
  children,
  pulse = false,
  className,
}: {
  tone?: StatusTone;
  children?: ReactNode;
  pulse?: boolean;
  className?: string;
}) {
  const s = STATUS[tone];
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1',
        'text-caption font-medium leading-none',
        s.cls,
        className,
      )}
    >
      <span
        className={cn('h-1.5 w-1.5 shrink-0 rounded-full', s.dot, pulse && 'animate-pulse')}
        aria-hidden="true"
      />
      {children ?? s.label}
    </span>
  );
}

/* ── MetricCard · 指标卡 ────────────────────────────────────────── */
export function MetricCard({
  label,
  value,
  unit,
  hint,
  icon,
  trend,
  className,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  hint?: string;
  icon?: ReactNode;
  /** trend > 0 用朱砂（涨），< 0 用靛青（跌），遵循中文语境 */
  trend?: number;
  className?: string;
}) {
  return (
    <div className={cn('paper-card hover-lift flex flex-col gap-1.5 rounded-xl px-4 py-3.5', className)}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-caption font-medium text-text-tertiary">{label}</span>
        {icon && <span className="text-text-muted">{icon}</span>}
      </div>
      <div className="flex items-baseline gap-1">
        <span className="text-h2 font-semibold tabular-nums leading-none text-text">{value}</span>
        {unit && <span className="text-caption text-text-tertiary">{unit}</span>}
        {typeof trend === 'number' && trend !== 0 && (
          <span
            className={cn(
              'ml-auto text-caption font-medium tabular-nums',
              trend > 0 ? 'text-primary' : 'text-info',
            )}
          >
            {trend > 0 ? '+' : ''}{trend}
          </span>
        )}
      </div>
      {hint && <span className="text-caption text-text-muted">{hint}</span>}
    </div>
  );
}

/* ── SectionHeader · 区块标题 ───────────────────────────────────── */
export function SectionHeader({
  title,
  eyebrow,
  description,
  actions,
  className,
}: {
  title: ReactNode;
  eyebrow?: string;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-end justify-between gap-3', className)}>
      <div className="min-w-0">
        {eyebrow && <div className="editorial-label mb-1 text-caption">{eyebrow}</div>}
        <h2 className="text-h3 font-semibold text-text">{title}</h2>
        {description && (
          <p className="mt-1 text-body-sm text-text-secondary">{description}</p>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

/* ── Toolbar · 统一操作条 ───────────────────────────────────────── */
export function Toolbar({
  left,
  right,
  className,
}: {
  left?: ReactNode;
  right?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex shrink-0 flex-wrap items-center justify-between gap-3',
        'paper-inset rounded-lg px-3 py-2',
        className,
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">{left}</div>
      <div className="flex shrink-0 items-center gap-2">{right}</div>
    </div>
  );
}

/* ── Skeleton · 骨架屏 ─────────────────────────────────────────── */
export function Skeleton({
  className,
  lines = 1,
}: {
  className?: string;
  lines?: number;
}) {
  return (
    <div className={cn('flex flex-col gap-2', className)} aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => (
        <div
          key={i}
          className="skeleton-shimmer h-3.5 rounded-md"
          style={{ width: `${100 - (i % 3) * 14}%` }}
        />
      ))}
    </div>
  );
}
