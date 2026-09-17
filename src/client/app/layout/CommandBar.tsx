import type { ReactNode } from 'react';
import { Command as CommandIcon, Search } from 'lucide-react';
import { Kbd } from '@/ui/Kbd';
import { cn } from '@/shared/utils/cn';
import { useCommandPalette } from './CommandPalette';

export interface CommandBarProps {
  /** 左侧附加内容（面包屑、标题等） */
  left?: ReactNode;
  /** 右侧附加内容（页面 header / headerActions） */
  right?: ReactNode;
  /** 点击命令条时的回调；默认走 CommandPaletteProvider */
  onOpenPalette?: () => void;
  className?: string;
}

/** 命令条：冰缝输入槽 + 琥珀命令点 */
export function CommandBar({ left, right, onOpenPalette, className }: CommandBarProps) {
  const { open } = useCommandPalette();
  const handleOpen = onOpenPalette ?? open;

  return (
    <div className={cn('flex h-full min-w-0 flex-1 items-center gap-3', className)}>
      {left}
      <button
        type="button"
        onClick={handleOpen}
        className={cn(
          'group flex h-8 min-w-0 flex-1 items-center gap-2',
          'rounded-sm border border-border bg-bg-secondary/80',
          'px-2.5 text-left',
          'shadow-[0_1px_0_oklch(1_0_0/0.4)_inset]',
          'dark:shadow-[0_1px_0_oklch(1_0_0/0.04)_inset]',
          'transition-[border-color,box-shadow] duration-fast ease-feed',
          'hover:border-melt-400/50',
          'focus-visible:outline-none focus-visible:border-melt-400 focus-visible:shadow-focus',
        )}
        title="命令面板"
      >
        <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
          <span className="absolute inset-0 rounded-full bg-melt-500/15" />
          <Search className="relative h-3 w-3 text-melt-700 dark:text-melt-400" strokeWidth={2} />
        </span>
        <span className="min-w-0 flex-1 truncate text-caption text-text-tertiary">
          <span className="font-mono text-[10px] tracking-[0.12em] text-text-muted">CMD</span>
          <span className="mx-1.5 text-border">/</span>
          搜索文档 · 切换样方 · 跳转页面
        </span>
        <Kbd>
          <CommandIcon className="mr-0.5 inline h-2.5 w-2.5" />
          K
        </Kbd>
      </button>
      {right}
    </div>
  );
}

CommandBar.displayName = 'CommandBar';
