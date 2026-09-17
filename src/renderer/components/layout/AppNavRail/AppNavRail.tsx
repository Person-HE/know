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
} from 'lucide-react';
import { ROUTES } from '@/constants/routes';
import { cn } from '@/utils/cn';

interface NavEntry {
  label: string;
  path: string;
  icon: typeof LayoutGrid;
  match: (pathname: string) => boolean;
}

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
    label: '设置',
    path: ROUTES.SETTINGS,
    icon: Settings,
    match: (p) => p.startsWith(ROUTES.SETTINGS),
  },
];

export function AppNavRail({ className }: { className?: string }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();

  const activeIndex = NAV.findIndex((n) => n.match(pathname));
  const active = activeIndex >= 0 ? NAV[activeIndex] : null;

  return (
    <nav
      className={cn(
        'kb-nav-rail relative z-sticky flex h-full w-16 shrink-0 flex-col items-center',
        'border-r border-border bg-bg-secondary',
        className
      )}
      aria-label="主导航"
    >
      {/* 顶部：灯笼图腾（火珠收尾） */}
      <button
        onClick={() => navigate(ROUTES.WORKSPACE)}
        className="flex h-14 w-full items-center justify-center border-b border-divider text-primary"
        aria-label="回到工作台"
      >
        <div className="light-ring flex h-8 w-8 flex-col items-center justify-center">
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" aria-hidden="true">
            <path d="M7 13c0-3 2.5-5 2.5-8" stroke="url(#beacon-grad)" strokeWidth="1.6" strokeLinecap="round" />
            <path d="M9 12c0-2.2 1.8-3.8 1.8-6.2M11 11c0-1.8 1.5-3 1.5-5" stroke="url(#beacon-grad)" strokeWidth="1.6" strokeLinecap="round" />
            <circle cx="7.5" cy="15" r="2" fill="var(--color-glint-500)" />
            <circle cx="11" cy="14" r="1.5" fill="var(--color-glint-400)" opacity="0.7" />
            <defs>
              <linearGradient id="beacon-grad" x1="7" y1="5" x2="11" y2="12" gradientUnits="userSpaceOnUse">
                <stop stopColor="var(--color-glint-300)" />
                <stop offset="1" stopColor="var(--color-glint-600)" />
              </linearGradient>
            </defs>
          </svg>
        </div>
      </button>

      {/* 竹骨分段：主区域 */}
      <div className="flex flex-1 flex-col items-center py-4">
        {/* 骨架纵轴刻度 */}
        <div className="relative flex flex-col items-center gap-2">
          {NAV.map((entry, i) => {
            const Icon = entry.icon;
            const isActive = i === activeIndex;
            return (
              <button
                key={entry.path}
                onClick={() => navigate(entry.path)}
                className="group relative flex flex-col items-center gap-1 px-1 py-2 rounded-sm"
                aria-current={isActive ? 'page' : undefined}
                title={entry.label}
              >
                {/* 竹骨分支刻度线（骨刻纹） */}
                <span
                  className={cn(
                    'absolute -left-4 top-1/2 h-px w-3 -translate-y-1/2 text-[0]',
                    isActive ? 'bg-glint-500' : 'bg-bone-300 group-hover:bg-bone-400'
                  )}
                />
                <span
                  className={cn(
                    'absolute -left-6 top-1/2 -translate-y-1/2 font-mono text-[9px] leading-none text-text-muted',
                    isActive && 'text-glint-600'
                  )}
                >
                  {String(i + 1).padStart(2, '0')}
                </span>

                {/* 墨珠（活动态）：沿墨轴洇渗，墨珠即渗透前沿 */}
                {isActive && (
                  <motion.span
                    layoutId="lantern-beacon"
                    transition={{ type: 'spring', stiffness: 240, damping: 34, mass: 1.2 }}
                    className="absolute -left-1.5 top-1/2 -translate-y-1/2"
                  >
                    <span
                      className="block h-6 w-1 rounded-full bg-glint-500"
                      style={{ boxShadow: '0 0 6px var(--color-glint-400 / 0.8), 0 0 14px var(--color-glint-500 / 0.5)' }}
                    />
                  </motion.span>
                )}

                <Icon
                  className={cn(
                    'h-[18px] w-[18px] transition-colors',
                    isActive ? 'text-glint-500' : 'text-bone-400 group-hover:text-text-secondary'
                  )}
                />
                <span
                  className={cn(
                    'text-[10px] leading-none transition-colors',
                    isActive ? 'text-glint-600 font-medium' : 'text-text-muted'
                  )}
                >
                  {entry.label}
                </span>
              </button>
            );
          })}

          {/* 火光照亮的纸面沿骨轴平移 */}
          {active && (
            <motion.span
              layoutId="beacon-active-bg"
              transition={{ type: 'spring', stiffness: 240, damping: 36, mass: 1.25 }}
              className="absolute inset-x-[-4px] inset-y-[-2px] -z-10 rounded-md bg-glint-500/8 ring-1 ring-glint-400/40 shadow-sm"
            />
          )}
        </div>
      </div>

      <div className="flex w-full flex-col items-center">
        <span className="h-6 w-px bg-bone-200" />
        <button
          onClick={() => navigate(ROUTES.PROFILE)}
          className={cn(
            'group relative flex flex-col items-center gap-1 px-1 py-2 mt-2 rounded-md transition-colors',
            pathname.startsWith(ROUTES.PROFILE) && 'bg-glint-500/8 ring-1 ring-glint-400/40 text-glint-700'
          )}
          aria-current={pathname.startsWith(ROUTES.PROFILE) ? 'page' : undefined}
          title="个人"
        >
          {pathname.startsWith(ROUTES.PROFILE) && (
            <span className="absolute -left-1.5 top-1/2 -translate-y-1/2 block h-6 w-1 rounded-full bg-glint-500" style={{ boxShadow: '0 0 6px var(--color-glint-400 / 0.8)' }} />
          )}
          <span className="absolute -left-6 top-1/2 -translate-y-1/2 font-mono text-[9px] text-text-muted">08</span>
          <UserRound className={cn('h-[18px] w-[18px] transition-colors', pathname.startsWith(ROUTES.PROFILE) ? 'text-glint-500' : 'text-bone-400 group-hover:text-text-secondary')} />
          <span className={cn('text-[10px] transition-colors', pathname.startsWith(ROUTES.PROFILE) ? 'text-glint-600 font-medium' : 'text-text-muted')}>个人</span>
        </button>
      </div>
    </nav>
  );
}

AppNavRail.displayName = 'AppNavRail';
