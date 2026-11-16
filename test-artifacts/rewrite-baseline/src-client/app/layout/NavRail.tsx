import { useLocation, useNavigate } from 'react-router-dom';
import { motion } from 'motion/react';
import {
  LayoutGrid,
  Network,
  MessageSquare,
  FileStack,
  Library,
  Sparkles,
  Settings,
  UserRound,
  BrainCircuit,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { ROUTES } from '@/shared/constants/routes';
import { cn } from '@/shared/utils/cn';

interface NavEntry {
  label: string;
  path: string;
  icon: LucideIcon;
  match: (pathname: string) => boolean;
}

/** 主导航：与旧 AppNavRail 一致（工作台/图谱/问答/草稿/知识库/蒸馏/设置） */
const NAV: NavEntry[] = [
  {
    label: '工作台',
    path: ROUTES.WORKSPACE,
    icon: LayoutGrid,
    match: (p) => p === ROUTES.WORKSPACE,
  },
  {
    label: '图谱',
    path: ROUTES.GRAPH,
    icon: Network,
    match: (p) => p.startsWith(ROUTES.GRAPH),
  },
  {
    label: '问答',
    path: ROUTES.CHAT,
    icon: MessageSquare,
    match: (p) => p.startsWith(ROUTES.CHAT),
  },
  {
    label: '草稿',
    path: ROUTES.DRAFTS,
    icon: FileStack,
    match: (p) => p.startsWith(ROUTES.DRAFTS),
  },
  {
    label: '知识库',
    path: ROUTES.KB_LIST,
    icon: Library,
    match: (p) => p.startsWith(ROUTES.KB_LIST),
  },
  {
    label: '蒸馏',
    path: ROUTES.PERSONAL_DISTILL,
    icon: Sparkles,
    match: (p) => p.startsWith(ROUTES.PERSONAL_DISTILL),
  },
  {
    label: '认知体系',
    path: ROUTES.COGNITIVE_SYSTEM,
    icon: BrainCircuit,
    match: (p) => p.startsWith(ROUTES.COGNITIVE_SYSTEM),
  },
  {
    label: '设置',
    path: ROUTES.SETTINGS,
    icon: Settings,
    match: (p) => p.startsWith(ROUTES.SETTINGS),
  },
];

export interface NavRailProps {
  className?: string;
}

/**
 * 进给刻度导航：当前项是「刀位」——左侧刻度尺上的指针，
 * 不是高亮色块。其余项只显示图标 + 竖排短标签。
 */
export function NavRail({ className }: NavRailProps) {
  const { pathname } = useLocation();
  const navigate = useNavigate();

  const activeIndex = NAV.findIndex((n) => n.match(pathname));
  const active = activeIndex >= 0 ? activeIndex : -1;

  return (
    <nav
      className={cn(
        'relative z-sticky flex h-full w-[52px] shrink-0 flex-col',
        'border-r border-border bg-bg-secondary',
        'crack-grid-dense',
        className,
      )}
      aria-label="主导航"
    >
      {/* 刻度尺轨道 */}
      <div
        className="pointer-events-none absolute left-0 top-0 bottom-0 w-[3px]"
        aria-hidden="true"
      >
        <div className="absolute inset-y-0 left-0 w-px bg-seam" />
        {/* 每项一条刻度 */}
        <div className="absolute left-0 top-[72px] bottom-14 flex w-full flex-col justify-between py-1">
          {NAV.map((_, i) => (
            <div
              key={i}
              className={cn(
                'h-px transition-all duration-mid ease-feed',
                i === active ? 'w-3 bg-melt-500' : 'w-1.5 bg-ice-400/60',
              )}
            />
          ))}
        </div>
      </div>

      {/* 冻核图腾 */}
      <button
        type="button"
        onClick={() => navigate(ROUTES.WORKSPACE)}
        className="relative flex h-14 w-full items-center justify-center border-b border-divider"
        aria-label="Know · 回到工作台"
      >
        <svg viewBox="0 0 28 28" className="h-6 w-6 text-melt-600 dark:text-melt-400" fill="none" aria-hidden="true">
          {/* 六角冰核 */}
          <path
            d="M14 3.5 L22 8.2 L22 17.8 L14 22.5 L6 17.8 L6 8.2 Z"
            stroke="currentColor"
            strokeWidth="1.2"
            opacity="0.85"
          />
          <path d="M14 3.5 V22.5 M6 8.2 L22 17.8 M22 8.2 L6 17.8" stroke="currentColor" strokeWidth="0.7" opacity="0.45" />
          <circle cx="14" cy="13" r="2.2" fill="currentColor" />
        </svg>
      </button>

      <div className="relative flex flex-1 flex-col items-stretch gap-0.5 py-2">
        {NAV.map((entry, i) => {
          const isActive = i === active;
          const Icon = entry.icon;
          return (
            <button
              key={entry.path}
              type="button"
              onClick={() => navigate(entry.path)}
              className={cn(
                'group relative flex h-12 w-full flex-col items-center justify-center gap-0.5',
                'transition-colors duration-fast',
                isActive
                  ? 'text-melt-700 dark:text-melt-300'
                  : 'text-text-tertiary hover:text-text',
              )}
              title={entry.label}
              aria-current={isActive ? 'page' : undefined}
            >
              {/* 活动态：进给指针 */}
              {isActive && (
                <motion.span
                  layoutId="nav-feed-pointer"
                  className="absolute left-0 top-1/2 h-7 w-[3px] -translate-y-1/2 bg-melt-500"
                  style={{ borderRadius: '0 1px 1px 0' }}
                  transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                />
              )}
              {isActive && (
                <span className="absolute inset-y-1 left-1 right-0.5 rounded-sm bg-melt-500/8 dark:bg-melt-400/12" />
              )}
              <Icon className="relative h-4 w-4" strokeWidth={1.6} />
              <span className="relative text-[9px] leading-none tracking-wide">{entry.label}</span>
            </button>
          );
        })}
      </div>

      {/* 底部：画像 */}
      <button
        type="button"
        onClick={() => navigate(ROUTES.PROFILE)}
        className={cn(
          'flex h-11 w-full flex-col items-center justify-center border-t border-divider gap-0.5',
          pathname.startsWith(ROUTES.PROFILE)
            ? 'text-melt-700 dark:text-melt-300'
            : 'text-text-tertiary hover:text-text',
        )}
        title="个人画像"
      >
        <UserRound className="h-4 w-4" strokeWidth={1.6} />
        <span className="text-[9px] leading-none">画像</span>
      </button>
    </nav>
  );
}
