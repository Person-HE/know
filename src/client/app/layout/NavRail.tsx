import { useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutGrid, Network, MessageSquare, FileStack, Library,
  Settings, BrainCircuit, BookOpenText,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { ROUTES } from '@/shared/constants/routes';
import { cn } from '@/shared/utils/cn';

interface NavEntry {
  label: string;
  path: string;
  icon: LucideIcon;
  match: (pathname: string) => boolean;
  /** 分组键 */
  group: 'work' | 'assets' | 'system';
}

const GROUPS: Array<{ key: NavEntry['group']; label: string }> = [
  { key: 'work', label: '工作区' },
  { key: 'assets', label: '知识资产' },
  { key: 'system', label: '系统' },
];

const NAV: NavEntry[] = [
  { label: '工作台', path: ROUTES.WORKSPACE,         icon: LayoutGrid,    group: 'work',   match: (p) => p === ROUTES.WORKSPACE },
  { label: '图谱',   path: ROUTES.GRAPH,              icon: Network,       group: 'work',   match: (p) => p.startsWith(ROUTES.GRAPH) },
  { label: '问答',   path: ROUTES.CHAT,               icon: MessageSquare, group: 'work',   match: (p) => p.startsWith(ROUTES.CHAT) },
  { label: '草稿',   path: ROUTES.DRAFTS,             icon: FileStack,     group: 'work',   match: (p) => p.startsWith(ROUTES.DRAFTS) },
  { label: '知识库', path: ROUTES.KB_LIST,            icon: Library,       group: 'assets', match: (p) => p.startsWith(ROUTES.KB_LIST) },
  { label: '认知内核', path: ROUTES.COGNITIVE_KERNEL, icon: BrainCircuit,  group: 'assets', match: (p) => p.startsWith(ROUTES.COGNITIVE_KERNEL) },
  { label: '设置',   path: ROUTES.SETTINGS,           icon: Settings,      group: 'system', match: (p) => p.startsWith(ROUTES.SETTINGS) },
];

export interface NavRailProps {
  className?: string;
}

/**
 * v2 · 编辑室侧栏导航
 * 52px 图标轨 + 9px 竖排小字换成 152px 分组侧栏：
 * 18px 图标 + 13px 横排标签，分组有栏目名，当前项是朱砂左缘纸卡。
 * title 属性逐一保留（桌面 e2e 的 [title="…"] 选择器依赖它）。
 */
export function NavRail({ className }: NavRailProps) {
  const { pathname } = useLocation();
  const navigate = useNavigate();

  const activePath =
    NAV.find((n) => n.match(pathname))?.path ?? ROUTES.WORKSPACE;

  const renderItem = (entry: NavEntry) => {
    const isActive = activePath === entry.path;
    const Icon = entry.icon;
    return (
      <button
        key={entry.path}
        type="button"
        onClick={() => navigate(entry.path)}
        title={entry.label}
        aria-current={isActive ? 'page' : undefined}
        className={cn(
          'group relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2',
          'text-left text-body-sm font-medium pressable',
          'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary',
          isActive
            ? 'bg-surface text-text shadow-paper-1'
            : 'text-text-secondary hover:bg-surface-hover hover:text-text',
        )}
      >
        {isActive && (
          <span
            className="absolute inset-y-1 left-0 w-[3px] rounded-r-full bg-primary"
            aria-hidden="true"
          />
        )}
        <Icon
          className={cn(
            'h-[18px] w-[18px] shrink-0',
            isActive ? 'text-primary' : 'text-text-tertiary group-hover:text-text-secondary',
          )}
          strokeWidth={1.8}
        />
        <span className="truncate">{entry.label}</span>
      </button>
    );
  };

  return (
    <nav
      className={cn(
        'relative z-sticky flex h-full w-[152px] shrink-0 flex-col',
        'border-r border-border bg-bg-secondary paper-surface',
        className,
      )}
      aria-label="主导航"
    >
      {/* 品牌区：文字标 + 栏目感 */}
      <button
        type="button"
        onClick={() => navigate(ROUTES.WORKSPACE)}
        className="flex h-14 shrink-0 items-center gap-2.5 border-b border-divider px-3 text-left pressable hover:bg-surface-hover"
        aria-label="Know · 回到工作台"
      >
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-fg-on-solid shadow-paper-1">
          <BookOpenText className="h-[18px] w-[18px]" strokeWidth={1.8} />
        </span>
        <span className="min-w-0">
          <span className="block font-serif text-base font-semibold leading-tight tracking-tight text-text">
            Know
          </span>
          <span className="block text-caption leading-tight text-text-tertiary">
            知识编辑室
          </span>
        </span>
      </button>

      <div className="kb-scrollbar-thin min-h-0 flex-1 overflow-y-auto px-2 py-3">
        {GROUPS.map((g) => (
          <div key={g.key} className="mb-4 last:mb-0">
            <div className="editorial-label mb-1.5 px-2.5 text-caption">{g.label}</div>
            <div className="flex flex-col gap-0.5">
              {NAV.filter((n) => n.group === g.key).map(renderItem)}
            </div>
          </div>
        ))}
      </div>

      {/* 底部：当前知识库锚点 */}
      <div className="shrink-0 border-t border-divider px-3 py-3">
        <div className="flex items-center gap-2">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-success" aria-hidden="true" />
          <span className="min-w-0 truncate text-caption text-text-tertiary">
            本地知识库 · 已连接
          </span>
        </div>
      </div>
    </nav>
  );
}
