import { useEffect, useState, type ReactNode } from 'react';
import type { CSSProperties } from 'react';
import { cn } from '@/shared/utils/cn';

/** 冻融仪进度事件负载 */
export interface FreezeMeterProgress {
  taskId?: string;
  percent: number;
  phase?: string;
  message?: string | null;
  /** 任务态：running / error / completed / idle */
  state?: 'running' | 'error' | 'completed' | 'idle';
}

/** 状态读数（由业务层通过 CustomEvent 或 props 注入） */
export interface StatusBarReadings {
  /** 当前样方名 */
  currentPlot?: string | null;
  /** 待解冻数量（pending docs / tasks） */
  pendingThaw?: number;
  /** 裂隙边数（图谱边） */
  crackEdges?: number;
  /** 监测中的任务数 */
  monitoring?: number;
}

export interface StatusBarProps {
  readings?: StatusBarReadings;
  /** 页面自定义状态内容（MainLayout 的 statusbar 槽） */
  children?: ReactNode;
  className?: string;
}

function Reading({ label, value }: { label: string; value: string | number }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-caption text-text-tertiary">
      <span className="text-text-muted">{label}</span>
      <span className="tabular-nums font-medium text-text-secondary">{value}</span>
    </span>
  );
}

/**
 * 状态栏 · 含 FREEZE METER（冻融仪）+ SealStamp 槽
 * 监听 window 事件 `kb:task-progress` 驱动进给指针。
 * 结构对齐旧 MainLayout footer：骨架读数 | 内容 | 骑缝章。
 */
export function StatusBar({ readings, children, className }: StatusBarProps) {
  const [progress, setProgress] = useState<FreezeMeterProgress>({
    percent: 0,
    state: 'idle',
  });
  const [seal, setSeal] = useState<{ text: string; key: number } | null>(null);

  // 任务进度 → 冻融仪
  useEffect(() => {
    const onProgress = (e: Event) => {
      const detail = (e as CustomEvent<FreezeMeterProgress>).detail;
      if (!detail || typeof detail.percent !== 'number') return;
      setProgress({
        ...detail,
        percent: Math.min(100, Math.max(0, detail.percent)),
        state: detail.state ?? (detail.percent >= 100 ? 'completed' : 'running'),
      });
    };
    window.addEventListener('kb:task-progress', onProgress);
    return () => window.removeEventListener('kb:task-progress', onProgress);
  }, []);

  // 骑缝章：任务收尾印
  useEffect(() => {
    let timer: number | undefined;
    const onSeal = (e: Event) => {
      const text = (e as CustomEvent<string>).detail || '讫';
      setSeal((prev) => ({ text, key: (prev?.key ?? 0) + 1 }));
      if (timer != null) window.clearTimeout(timer);
      timer = window.setTimeout(() => setSeal(null), 4200);
    };
    window.addEventListener('kb:seal', onSeal);
    return () => {
      window.removeEventListener('kb:seal', onSeal);
      if (timer != null) window.clearTimeout(timer);
    };
  }, []);

  const meterState =
    progress.state === 'idle'
      ? 'feed-pointer-idle'
      : progress.state === 'error'
        ? 'feed-pointer-error'
        : progress.percent == null
          ? 'feed-pointer-indeterminate'
          : '';

  const stateLabel =
    progress.state === 'error'
      ? '故障'
      : progress.state === 'completed'
        ? '完成'
        : progress.state === 'running'
          ? `${Math.round(progress.percent)}%`
          : '待命';

  return (
    <footer
      className={cn(
        'relative z-sticky flex h-8 shrink-0 items-center gap-4',
        'border-t border-border bg-surface seam-line-t grain-overlay',
        'px-4',
        className,
      )}
    >
      {/* 骨架读数（MainLayout STAGE 锚点） */}
      <span className="flex shrink-0 items-center gap-2 font-mono text-[10px] leading-none text-text-tertiary">
        <span
          className={cn(
            'inline-block h-1.5 w-1.5 rounded-full',
            progress.state === 'running'
              ? 'animate-pulse bg-melt-500'
              : progress.state === 'error'
                ? 'bg-error'
                : progress.state === 'completed'
                  ? 'bg-success'
                  : 'bg-chip',
          )}
        />
        <span className="tabular-nums">STAGE</span>
      </span>

      {/* 冻融仪进给指针 */}
      <div className="flex min-w-0 shrink-0 items-center gap-2">
        <span className="hidden font-mono text-[10px] tracking-wider text-text-tertiary sm:inline">
          FREEZE METER
        </span>
        <div className={cn('feed-pointer w-24 min-w-0', meterState)}>
          <div className="feed-pointer-track" />
          <div
            className="feed-pointer-fill"
            style={{ '--feed-pct': `${progress.percent}%` } as CSSProperties}
          />
          <div
            className="feed-pointer-needle"
            style={{ '--feed-pct': `${progress.percent}%` } as CSSProperties}
          />
        </div>
        <span className="shrink-0 tabular-nums text-[10px] text-text-muted">{stateLabel}</span>
        {progress.phase && (
          <span className="hidden max-w-24 truncate text-[10px] text-text-tertiary lg:inline">
            {progress.phase}
          </span>
        )}
      </div>

      {/* 页面状态内容 + 业务读数 */}
      <div className="flex h-full min-w-0 flex-1 items-center gap-6 overflow-hidden text-caption">
        {children}
        {readings && (
          <>
            {readings.currentPlot != null && readings.currentPlot !== '' && (
              <Reading label="样方" value={readings.currentPlot} />
            )}
            <Reading label="待解冻" value={readings.pendingThaw ?? 0} />
            <Reading label="裂隙边" value={readings.crackEdges ?? 0} />
            <Reading label="监测" value={readings.monitoring ?? 0} />
          </>
        )}
      </div>

      {/* 骑缝章 */}
      {seal && (
        <span key={seal.key} className="seal-stamp ml-auto shrink-0" aria-label="任务完成">
          {seal.text}
        </span>
      )}
    </footer>
  );
}

StatusBar.displayName = 'StatusBar';
