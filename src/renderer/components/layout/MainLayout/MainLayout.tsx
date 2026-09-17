import { createContext, useContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Command as CommandIcon, X, GripVertical, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/utils/cn';
import { AppHeader } from '../AppHeader/AppHeader';
import { AppSidebar } from '../AppSidebar/AppSidebar';
import { AppNavRail } from '../AppNavRail/AppNavRail';
import { SelectionLight } from '@/components/business/SelectionLight/SelectionLight';
import { CommandPaletteProvider, useCommandPalette } from '../CommandPalette';
import { useResizable } from '@/hooks/useResizable';

/** 触发骑缝章（结尾时刻）：任务收尾时业务层调用 */
export function stampSeal(text = '讫') {
  window.dispatchEvent(new CustomEvent('kb:seal', { detail: text }));
}

/** 骑缝章：任务完成时状态栏盖一枚朱砂印，数息后淡出（峰终定律的"终"） */
function SealStamp() {
  const [stamp, setStamp] = useState<{ text: string; key: number } | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    const onSeal = (e: Event) => {
      const text = (e as CustomEvent<string>).detail || '讫';
      setStamp((prev) => ({ text, key: (prev?.key ?? 0) + 1 }));
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setStamp(null), 4200);
    };
    window.addEventListener('kb:seal', onSeal);
    return () => {
      window.removeEventListener('kb:seal', onSeal);
      window.clearTimeout(timer);
    };
  }, []);
  if (!stamp) return null;
  return (
    <span key={stamp.key} className="seal-stamp ml-auto shrink-0" aria-label="任务完成">
      {stamp.text}
    </span>
  );
}

export interface MainLayoutProps {
  header?: ReactNode;
  sidebar?: ReactNode;
  banner?: ReactNode;
  children?: ReactNode;
  aside?: ReactNode;
  statusbar?: ReactNode;
  sidebarWidth?: number;
  asideWidth?: number;
  /* 是否显示左侧进给刻度导航栏（默认 true） */
  navRail?: boolean;
  className?: string;
}

/* ──────────────────────────────────────────────────────────────
   区域化舞台：布局语义从「常驻四栏」改为「命令优先 + 浮层区域」。
   - 内容默认占满整个舞台（全幅）；
   - sidebar（文件树等）= 左侧按需滑出浮层区域（⌘B / 上下文控制，不占内容宽度）；
   - aside（蒸馏/检查面板）= 右侧覆盖式检查面板（选中文档后呼出）。
   ────────────────────────────────────────────────────────────── */

interface StageRegionsValue {
  sourceOpen: boolean;
  inspectionOpen: boolean;
  openSource: () => void;
  closeSource: () => void;
  toggleSource: () => void;
  openInspection: () => void;
  closeInspection: () => void;
  toggleInspection: () => void;
}

const StageRegionsContext = createContext<StageRegionsValue | null>(null);

export function useStageRegions() {
  const ctx = useContext(StageRegionsContext);
  if (!ctx) throw new Error('useStageRegions 必须在 MainLayout 内使用');
  return ctx;
}

/** 命令式呼出右侧检查面板：渲染 MainLayout 的页面自身（不在 Provider 内）调用 */
export function openInspectionPanel(): void {
  window.dispatchEvent(new CustomEvent('kb:open-inspection'));
}

/* 全局命令条：挂在头部，点击呼出 ⌘K 命令面板 —— 命令优先的常驻锚点 */
function CommandBar({ left }: { left?: ReactNode }) {
  const { open } = useCommandPalette();
  return (
    <div className="flex h-full min-w-0 flex-1 items-center gap-3">
      {left}
      <button
        onClick={open}
        className="group flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg ink-frame bone-line bg-paper-50/60 px-3 text-left text-caption text-text-tertiary transition-all hover:bg-paper-100 hover:text-text-secondary"
        title="命令面板"
      >
        <CommandIcon className="h-4 w-4 shrink-0 text-glint-600" />
        <span className="flex-1 truncate">输入命令 / 搜索文档…</span>
        <kbd className="flex shrink-0 items-center gap-0.5 rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[10px] text-text-tertiary">
          ⌘ K
        </kbd>
      </button>
    </div>
  );
}

export function MainLayout({
  header,
  sidebar,
  banner,
  children,
  aside,
  statusbar,
  sidebarWidth: sidebarWidthProp = 300,
  asideWidth: asideWidthProp = 360,
  navRail = true,
  className,
}: MainLayoutProps) {
  const [sourceOpen, setSourceOpen] = useState(Boolean(sidebar));
  const [inspectionOpen, setInspectionOpen] = useState(false);

  /* 桌面端核心交互：面板拖拽调整宽度 */
  const sidebarResize = useResizable({ initial: sidebarWidthProp, min: 220, max: 520, axis: 'x', direction: 1 });
  const asideResize = useResizable({ initial: asideWidthProp, min: 280, max: 560, axis: 'x', direction: -1 });
  const sidebarWidth = sidebarResize.size;
  const asideWidth = asideResize.size;

  /* 用 ref 跟踪面板状态，供 keydown handler 读取最新值（避免闭包陈旧） */
  const sourceOpenRef = useRef(sourceOpen);
  const inspectionOpenRef = useRef(inspectionOpen);
  sourceOpenRef.current = sourceOpen;
  inspectionOpenRef.current = inspectionOpen;

  const openSource = useCallback(() => setSourceOpen(true), []);
  const closeSource = useCallback(() => setSourceOpen(false), []);
  const toggleSource = useCallback(() => setSourceOpen((v) => !v), []);
  const openInspection = useCallback(() => setInspectionOpen(true), []);
  const closeInspection = useCallback(() => setInspectionOpen(false), []);
  const toggleInspection = useCallback(() => setInspectionOpen((v) => !v), []);

  const regionValue = useMemo<StageRegionsValue>(
    () => ({ sourceOpen, inspectionOpen, openSource, closeSource, toggleSource, openInspection, closeInspection, toggleInspection }),
    [sourceOpen, inspectionOpen, openSource, closeSource, toggleSource, openInspection, closeInspection, toggleInspection],
  );

  // ⌘B：呼出/收起左侧源区域（文件树）；Esc：分层关闭（检查面板 → 文件树 → 命令面板）
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSourceOpen((v) => !v);
        return;
      }
      if (e.key === 'Escape') {
        // 由内到外逐层关闭：先检查面板，再文件树；阻止传播以免 CommandPalette 误收
        if (inspectionOpenRef.current) {
          e.stopPropagation();
          setInspectionOpen(false);
          return;
        }
        if (sourceOpenRef.current) {
          e.stopPropagation();
          setSourceOpen(false);
          return;
        }
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, []);

  // 页面自身（渲染 MainLayout 者）命令式呼出检查面板
  useEffect(() => {
    const onOpen = () => setInspectionOpen(true);
    window.addEventListener('kb:open-inspection', onOpen);
    return () => window.removeEventListener('kb:open-inspection', onOpen);
  }, []);

  return (
    <CommandPaletteProvider>
      <StageRegionsContext.Provider value={regionValue}>
        <div className={cn('flex h-screen flex-col overflow-hidden bg-bg lantern-paper', className)}>
          <AppHeader>
            <div className="flex h-full w-full items-center gap-4">
              {/* 命令优先：全局命令条常驻首位 */}
              <div className="order-first flex min-w-0 flex-1 items-center">
                <CommandBar left={<div className="hidden md:block" />} />
              </div>
              {/* 页面各自的操作收敛到右侧 */}
              {header && <div className="ml-4 flex shrink-0 items-center gap-4">{header}</div>}
            </div>
          </AppHeader>

          {banner && (
            <div className="z-sticky shrink-0 border-b border-border bg-surface bone-line">
              {banner}
            </div>
          )}

          <div className="flex flex-1 overflow-hidden">
            {navRail && <AppNavRail />}

            {/* 文件树收起时的展开按钮 */}
            {sidebar && !sourceOpen && (
              <button
                onClick={openSource}
                className="flex shrink-0 flex-col items-center bg-surface border-r border-border py-3 px-1 text-text-tertiary hover:text-glint-600 hover:bg-paper-100 transition-colors"
                title="展开文件树 (⌘B)"
                aria-label="展开文件树"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            )}

            {/* 左侧源区域（文件树）：常驻 flex 布局，与主内容并排，不再遮挡 */}
            {sidebar && sourceOpen && (
              <>
                <div className="flex shrink-0 flex-col shadow-sm" style={{ width: sidebarWidth }}>
                  <AppSidebar width="100%" isCollapsed={false} className="border-r-0">
                    {sidebar}
                  </AppSidebar>
                </div>
                {/* 分割条：关闭按钮（上）和拖拽区域（下）完全分离 */}
                <div className="flex shrink-0 w-6 flex-col items-center bg-surface border-r border-border">
                  <button
                    onClick={closeSource}
                    className="mt-2 p-1 rounded text-text-tertiary hover:text-glint-600 hover:bg-surface-hover transition-colors"
                    title="收起文件树 (⌘B)"
                    aria-label="收起文件树"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <div
                    {...sidebarResize.handleProps}
                    className={cn(
                      'flex-1 w-full cursor-col-resize flex items-center justify-center',
                      sidebarResize.isDragging && 'bg-glint-500/10'
                    )}
                  >
                    <GripVertical
                      className={cn(
                        'h-4 w-4 text-text-muted transition-opacity',
                        sidebarResize.isDragging ? 'opacity-100' : 'opacity-60'
                      )}
                    />
                  </div>
                </div>
              </>
            )}

            {/* 主舞台：内容区始终可见，不受文件树遮挡 */}
            <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-bg">
              {children}
            </main>

            {/* 检查面板收起时的展开按钮 */}
            {aside && !inspectionOpen && (
              <button
                onClick={openInspection}
                className="flex shrink-0 flex-col items-center bg-surface border-l border-border py-3 px-1 text-text-tertiary hover:text-glint-600 hover:bg-paper-100 transition-colors"
                title="展开检查面板"
                aria-label="展开检查面板"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
            )}

            {/* 右侧检查面板：常驻 flex 布局，与主内容并排 */}
            {aside && inspectionOpen && (
              <>
                {/* 分割条：拖拽区域（上）和关闭按钮（下）完全分离 */}
                <div className="flex shrink-0 w-6 flex-col items-center bg-surface border-l border-border">
                  <div
                    {...asideResize.handleProps}
                    className={cn(
                      'flex-1 w-full cursor-col-resize flex items-center justify-center',
                      asideResize.isDragging && 'bg-glint-500/10'
                    )}
                  >
                    <GripVertical
                      className={cn(
                        'h-4 w-4 text-text-muted transition-opacity',
                        asideResize.isDragging ? 'opacity-100' : 'opacity-60'
                      )}
                    />
                  </div>
                  <button
                    onClick={closeInspection}
                    className="mb-2 p-1 rounded text-text-tertiary hover:text-glint-600 hover:bg-surface-hover transition-colors"
                    title="收起检查面板"
                    aria-label="收起检查面板"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
                <div
                  className="flex shrink-0 flex-col overflow-hidden shadow-sm bg-bg-subtle bone-line lantern-paper"
                  style={{ width: asideWidth }}
                >
                  {aside}
                </div>
              </>
            )}
          </div>

          {statusbar && (
            <footer className="relative z-sticky flex h-8 shrink-0 items-center gap-4 border-t border-border bg-surface bone-line lantern-paper px-4">
              {/* 竹骨骨架读数 */}
              <span className="flex shrink-0 items-center gap-2 font-mono text-[10px] leading-none text-text-tertiary">
                <span className="inline-block h-1.5 w-1.5 rounded-full bg-chip" />
                <span className="tabular-nums">STAGE</span>
              </span>
              <div className="flex h-full flex-1 items-center gap-6 overflow-hidden text-caption">
                {statusbar}
              </div>
              <SealStamp />
            </footer>
          )}

          {/* 递火透光走线 —— 唯一极端夸张表达层 */}
          <SelectionLight />
        </div>
      </StageRegionsContext.Provider>
    </CommandPaletteProvider>
  );
}

MainLayout.displayName = 'MainLayout';