import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Command as CommandIcon,
  FilePlus2,
  FileText,
  LayoutGrid,
  Library,
  MessageSquare,
  Monitor,
  Moon,
  Network,
  PackageOpen,
  Settings,
  Sparkles,
  BrainCircuit,
  FileStack,
  Sun,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/shared/utils/cn';
import { Kbd } from '@/ui/Kbd';
import { ROUTES } from '@/shared/constants/routes';
import { kbApi, documentApi, kbKeys } from '@/shared/api';
import { useKbStore, useThemeStore } from '@/shared/stores';
import type { ThemeMode } from '@/shared/stores';
import { toast } from 'sonner';

/* ──────────────────────────────────────────────────────────────
   冻融命令面板 · ⌘K
   冰板浮层 + 左缘冰刻度选中 + 熔痕下划线
   ────────────────────────────────────────────────────────────── */

export interface CommandPaletteContextValue {
  open: () => void;
  close: () => void;
  isOpen: boolean;
}

const CommandPaletteContext = createContext<CommandPaletteContextValue>({
  open: () => {},
  close: () => {},
  isOpen: false,
});

export function useCommandPalette(): CommandPaletteContextValue {
  return useContext(CommandPaletteContext);
}

/* ── command model ──────────────────────────────────────────── */

type CommandSection = 'navigate' | 'actions' | 'theme' | 'kb' | 'docs';

interface CommandItem {
  id: string;
  section: CommandSection;
  label: string;
  /** extra match text (route path, English aliases) */
  keywords?: string;
  /** right-side kbd hint */
  hint?: string;
  icon?: LucideIcon;
  /** muted status chip */
  badge?: string;
  run: () => void;
}

interface CommandSectionMeta {
  id: CommandSection;
  title: string;
  order: number;
}

const SECTION_META: Record<CommandSection, CommandSectionMeta> = {
  docs: { id: 'docs', title: 'DOCUMENTS', order: 0 },
  navigate: { id: 'navigate', title: 'NAVIGATE', order: 1 },
  kb: { id: 'kb', title: 'KNOWLEDGE BASE', order: 2 },
  actions: { id: 'actions', title: 'ACTIONS', order: 3 },
  theme: { id: 'theme', title: 'THEME', order: 4 },
};

function matchesQuery(item: CommandItem, q: string): boolean {
  if (!q) return true;
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  const hay = `${item.label} ${item.keywords ?? ''} ${item.section}`.toLowerCase();
  return hay.includes(needle);
}

/** Palette-local query key — keeps search cache out of documentKeys surface */
function documentKeysPalette(kbId: number | null): readonly [string, number | null, string] {
  return ['documents', kbId, 'palette-search'] as const;
}

/* ── debounce ───────────────────────────────────────────────── */

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/* ── focus trap helper (mirrors ui/Modal) ───────────────────── */

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function trapFocus(container: HTMLElement, e: KeyboardEvent): void {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE));
  if (nodes.length === 0) {
    e.preventDefault();
    return;
  }
  const first = nodes[0]!;
  const last = nodes[nodes.length - 1]!;
  const active = document.activeElement;

  if (e.shiftKey) {
    if (active === first || !container.contains(active)) {
      e.preventDefault();
      last.focus();
    }
  } else if (active === last || !container.contains(active)) {
    e.preventDefault();
    first.focus();
  }
}

/* ── palette UI ─────────────────────────────────────────────── */

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
}

export function CommandPalette({ open, onClose }: CommandPaletteProps) {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const currentKbId = useKbStore((s) => s.currentKbId);
  const setCurrentKb = useKbStore((s) => s.setCurrentKb);
  const themeMode = useThemeStore((s) => s.mode);
  const setThemeMode = useThemeStore((s) => s.setMode);

  const debouncedQuery = useDebouncedValue(query, 220);
  const trimmedQuery = query.trim();

  /* KB list — only while palette is open */
  const { data: kbs = [] } = useQuery({
    queryKey: kbKeys.list(),
    queryFn: () => kbApi.list(),
    enabled: open,
    staleTime: 30_000,
  });

  /* Document search against current KB */
  const { data: docPage, isFetching: isSearchingDocs } = useQuery({
    queryKey: [...documentKeysPalette(currentKbId), debouncedQuery.trim()],
    queryFn: () => {
      if (currentKbId == null) throw new Error('no kb');
      return documentApi.listByKb(currentKbId, {
        keyword: debouncedQuery.trim(),
        pageSize: 8,
      });
    },
    enabled: open && currentKbId != null && debouncedQuery.trim().length > 0,
    staleTime: 10_000,
  });

  /* reset on open / close */
  useEffect(() => {
    if (!open) {
      setQuery('');
      setActiveIndex(0);
      return;
    }
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    // focus after portal paint
    const raf = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      window.cancelAnimationFrame(raf);
      previousFocusRef.current?.focus?.();
    };
  }, [open]);

  /* lock body scroll while open */
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  /* Escape wins over AppShell's window-capture layering (inspection → source → palette) */
  useEffect(() => {
    if (!open) return;
    const onEsc = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onEsc, { capture: true });
    return () => window.removeEventListener('keydown', onEsc, { capture: true });
  }, [open, onClose]);

  const runAndClose = useCallback(
    (fn: () => void) => {
      fn();
      onClose();
    },
    [onClose],
  );

  /* static + dynamic command sources */
  const commands = useMemo<CommandItem[]>(() => {
    const go = (path: string) => () => navigate(path);

    const nav: CommandItem[] = [
      {
        id: 'nav-workspace',
        section: 'navigate',
        label: '工作台',
        keywords: 'workspace gongzuotai',
        icon: LayoutGrid,
        run: go(ROUTES.WORKSPACE),
      },
      {
        id: 'nav-graph',
        section: 'navigate',
        label: '图谱',
        keywords: 'graph tupu',
        icon: Network,
        run: go(ROUTES.GRAPH),
      },
      {
        id: 'nav-chat',
        section: 'navigate',
        label: '问答',
        keywords: 'chat qa wenda',
        icon: MessageSquare,
        run: go(ROUTES.CHAT),
      },
      {
        id: 'nav-drafts',
        section: 'navigate',
        label: '草稿',
        keywords: 'drafts caogao',
        icon: FileStack,
        run: go(ROUTES.DRAFTS),
      },
      {
        id: 'nav-libraries',
        section: 'navigate',
        label: '样方',
        keywords: 'libraries kb knowledge base yangfang zhishiku',
        icon: Library,
        run: go(ROUTES.KB_LIST),
      },
      {
        id: 'nav-cogkernel',
        section: 'navigate',
        label: '认知内核',
        keywords: 'kernel cognitive distill zhengliu neike',
        icon: BrainCircuit,
        run: go(ROUTES.COGNITIVE_KERNEL),
      },
      {
        id: 'nav-settings',
        section: 'navigate',
        label: '设置',
        keywords: 'settings shezhi',
        icon: Settings,
        run: go(ROUTES.SETTINGS),
      },
      {
        id: 'nav-profile',
        section: 'navigate',
        label: '画像',
        keywords: 'profile personal huaxiang',
        icon: UserRound,
        run: go(ROUTES.PROFILE),
      },
    ];

    const actions: CommandItem[] = [
      {
        id: 'action-new-doc',
        section: 'actions',
        label: '新建文档',
        keywords: 'new document create xinjian wenjian',
        hint: 'N',
        icon: FilePlus2,
        run: () => {
          toast.info('新建文档：请在工作台文件树中选择目录后创建');
        },
      },
      {
        id: 'action-import-plot',
        section: 'actions',
        label: '导入样方',
        keywords: 'import plot sample daoru yangfang',
        hint: 'I',
        icon: PackageOpen,
        run: () => {
          toast.info('导入样方：前往「样方」页扫描本地目录');
        },
      },
    ];

    const themeEntries: Array<{ mode: ThemeMode; label: string; icon: LucideIcon; keywords: string }> =
      [
        { mode: 'light', label: '浅色主题', icon: Sun, keywords: 'light theme qianse' },
        { mode: 'dark', label: '深色主题', icon: Moon, keywords: 'dark theme shense' },
        { mode: 'system', label: '跟随系统', icon: Monitor, keywords: 'system theme gensui' },
      ];

    const theme: CommandItem[] = themeEntries.map((entry) => ({
      id: `theme-${entry.mode}`,
      section: 'theme',
      label: entry.label,
      keywords: entry.keywords,
      icon: entry.icon,
      badge: themeMode === entry.mode ? '当前' : undefined,
      run: () => setThemeMode(entry.mode),
    }));

    const kbItems: CommandItem[] = kbs.map((kb) => ({
      id: `kb-${kb.id}`,
      section: 'kb',
      label: kb.name,
      keywords: `kb library knowledge ${kb.id}`,
      icon: Library,
      badge: kb.id === currentKbId ? '当前' : kb.isReadonly ? '只读' : undefined,
      run: () => {
        setCurrentKb(kb.id, kb.name, kb.isReadonly);
        navigate(ROUTES.WORKSPACE);
      },
    }));

    // 后端 GET /knowledge-bases/{id}/documents 返回的是**数组**，不是 {items}；
    // keyword 参数后端不消费，命令面板用自己的 matchesQuery 对真实文档做过滤。
    const docItems: CommandItem[] = (Array.isArray(docPage) ? docPage : []).map((doc) => ({
      id: `doc-${doc.id}`,
      section: 'docs',
      label: doc.name,
      keywords: `${doc.relPath} ${doc.name}`,
      icon: FileText,
      run: () => {
        navigate(`${ROUTES.WORKSPACE}?path=${encodeURIComponent(doc.relPath)}`);
      },
    }));

    return [...docItems, ...nav, ...kbItems, ...actions, ...theme];
  }, [
    kbs,
    currentKbId,
    docPage,
    themeMode,
    navigate,
    setCurrentKb,
    setThemeMode,
  ]);

  const filtered = useMemo(
    () => commands.filter((c) => matchesQuery(c, trimmedQuery)),
    [commands, trimmedQuery],
  );

  /* group by section for render */
  const grouped = useMemo(() => {
    const map = new Map<CommandSection, CommandItem[]>();
    for (const item of filtered) {
      const list = map.get(item.section);
      if (list) list.push(item);
      else map.set(item.section, [item]);
    }
    return Array.from(map.entries())
      .map(([id, items]) => ({ meta: SECTION_META[id], items }))
      .sort((a, b) => a.meta.order - b.meta.order);
  }, [filtered]);

  /* clamp active index when list shrinks */
  useEffect(() => {
    if (activeIndex >= filtered.length) {
      setActiveIndex(Math.max(0, filtered.length - 1));
    }
  }, [filtered.length, activeIndex]);

  /* scroll selected row into view */
  useEffect(() => {
    if (!open || filtered.length === 0) return;
    const list = listRef.current;
    if (!list) return;
    const el = list.querySelector<HTMLElement>(`[data-cmd-index="${activeIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open, filtered.length]);

  const onKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'Tab') {
        if (panelRef.current) trapFocus(panelRef.current, e.nativeEvent);
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (filtered.length === 0) return;
        setActiveIndex((i) => (i + 1) % filtered.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (filtered.length === 0) return;
        setActiveIndex((i) => (i - 1 + filtered.length) % filtered.length);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const item = filtered[activeIndex];
        if (item) runAndClose(item.run);
      }
    },
    [filtered, activeIndex, onClose, runAndClose],
  );

  if (!open) return null;

  const showEmpty = filtered.length === 0;
  const showSearching = isSearchingDocs && trimmedQuery.length > 0;

  return createPortal(
    <div
      className="fixed inset-0 z-modal flex items-start justify-center px-4 pt-[12vh]"
      onKeyDown={onKeyDown}
      role="presentation"
    >
      {/* frost backdrop */}
      <div
        className="absolute inset-0 bg-ice-950/45 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        tabIndex={-1}
        data-command-palette="open"
        className={cn(
          'relative z-modal flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden',
          'rounded-sm border border-seam bg-surface-raised',
          'shadow-lg',
          'seam-line grain-overlay',
        )}
        style={{
          boxShadow:
            'var(--shadow-lg), inset 0 1px 0 oklch(1 0 0 / 0.55), inset 0 0 0 1px oklch(0.882 0.012 210 / 0.35)',
        }}
      >
        {/* search row */}
        <div className="flex shrink-0 items-center gap-2 border-b border-seam px-3 py-2.5">
          <CommandIcon className="h-4 w-4 shrink-0 text-melt-600" aria-hidden="true" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="输入命令 / 搜索文档…"
            className="min-w-0 flex-1 bg-transparent text-body text-text outline-none placeholder:text-text-muted placeholder:tracking-wide"
            autoComplete="off"
            spellCheck={false}
            aria-label="命令搜索"
            aria-controls="command-palette-list"
            aria-activedescendant={
              filtered[activeIndex] ? `cmd-opt-${filtered[activeIndex].id}` : undefined
            }
          />
          {showSearching ? (
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-text-muted">
              搜索中
            </span>
          ) : (
            <Kbd className="shrink-0">Esc</Kbd>
          )}
        </div>

        {/* results */}
        <div
          ref={listRef}
          id="command-palette-list"
          role="listbox"
          aria-label="命令列表"
          className="kb-scrollbar-thin min-h-0 flex-1 overflow-y-auto py-1.5"
        >
          {showEmpty ? (
            <div className="px-4 py-8 text-center">
              <p className="text-body-sm text-text-tertiary">
                {trimmedQuery ? '没有匹配的命令或文档' : '暂无可用命令'}
              </p>
              {trimmedQuery && currentKbId == null && (
                <p className="mt-1 text-caption text-text-muted">选择知识库后可搜索文档</p>
              )}
            </div>
          ) : (
            grouped.map(({ meta, items }) => (
              <div key={meta.id} className="mb-1 last:mb-0">
                <div className="flex items-center gap-2 px-3 pb-1 pt-2">
                  <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-text-muted">
                    {meta.title}
                  </span>
                  <span className="h-px flex-1 bg-seam/60" />
                </div>
                {items.map((item) => {
                  const index = filtered.indexOf(item);
                  const isActive = index === activeIndex;
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      id={`cmd-opt-${item.id}`}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      data-cmd-index={index}
                      onMouseMove={() => setActiveIndex(index)}
                      onClick={() => runAndClose(item.run)}
                      className={cn(
                        'relative flex w-full items-center gap-2.5 px-3 py-2 text-left',
                        'transition-colors duration-fast ease-out',
                        isActive ? 'bg-melt-500/10' : 'hover:bg-surface-hover',
                      )}
                    >
                      {/* left ice tick */}
                      <span
                        aria-hidden="true"
                        className={cn(
                          'absolute left-0 top-1/2 h-5 w-[2px] -translate-y-1/2 rounded-full',
                          isActive
                            ? 'bg-melt-500'
                            : 'bg-transparent',
                        )}
                        style={
                          isActive
                            ? {
                                boxShadow:
                                  '0 0 6px color-mix(in oklab, var(--color-melt-400) 70%, transparent)',
                              }
                            : undefined
                        }
                      />
                      {Icon && (
                        <Icon
                          className={cn(
                            'h-4 w-4 shrink-0 transition-colors',
                            isActive ? 'text-melt-600' : 'text-ice-400',
                          )}
                          aria-hidden="true"
                        />
                      )}
                      <span
                        className={cn(
                          'min-w-0 flex-1 truncate text-body-sm',
                          isActive ? 'text-text' : 'text-text-secondary',
                        )}
                      >
                        {item.label}
                      </span>
                      {item.keywords && item.section === 'docs' && (
                        <span className="max-w-[40%] shrink-0 truncate font-mono text-[10px] text-text-muted">
                          {item.keywords}
                        </span>
                      )}
                      {item.badge && (
                        <span
                          className={cn(
                            'shrink-0 rounded-sm border px-1.5 py-0.5 font-mono text-[10px] leading-none',
                            item.badge === '当前'
                              ? 'border-melt-400/50 bg-melt-500/10 text-melt-700'
                              : 'border-seam bg-bg-subtle text-text-tertiary',
                          )}
                        >
                          {item.badge}
                        </span>
                      )}
                      {item.hint && <Kbd className="shrink-0">{item.hint}</Kbd>}
                      {/* melt underline on active */}
                      {isActive && (
                        <span
                          aria-hidden="true"
                          className="absolute inset-x-3 bottom-0 h-px bg-gradient-to-r from-melt-500/80 via-melt-400/40 to-transparent"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        {/* footer hints */}
        <div className="flex shrink-0 items-center gap-3 border-t border-seam bg-bg-subtle/80 px-3 py-2">
          <span className="flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.1em] text-text-muted">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            <span className="ml-0.5 normal-case tracking-normal">选择</span>
          </span>
          <span className="flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.1em] text-text-muted">
            <Kbd>↵</Kbd>
            <span className="ml-0.5 normal-case tracking-normal">执行</span>
          </span>
          <span className="ml-auto font-mono text-[10px] uppercase tracking-[0.1em] text-text-muted">
            {filtered.length} RESULTS
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}

CommandPalette.displayName = 'CommandPalette';

/* ── provider ───────────────────────────────────────────────── */

export function CommandPaletteProvider({
  children,
  onOpen,
}: {
  children?: ReactNode;
  /** optional side-effect when palette opens (telemetry / external hooks) */
  onOpen?: () => void;
}) {
  const [isOpen, setIsOpen] = useState(false);

  const open = useCallback(() => {
    setIsOpen(true);
  }, []);

  const close = useCallback(() => setIsOpen(false), []);

  // ⌘K / Ctrl+K 呼出（再按关闭）
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // open() side-effect callback (not inside setState updater)
  const prevOpenRef = useRef(false);
  useEffect(() => {
    if (isOpen && !prevOpenRef.current) onOpen?.();
    prevOpenRef.current = isOpen;
  }, [isOpen, onOpen]);

  const value = useMemo<CommandPaletteContextValue>(
    () => ({ open, close, isOpen }),
    [open, close, isOpen],
  );

  return (
    <CommandPaletteContext.Provider value={value}>
      {children}
      <CommandPalette open={isOpen} onClose={close} />
    </CommandPaletteContext.Provider>
  );
}

CommandPaletteProvider.displayName = 'CommandPaletteProvider';
