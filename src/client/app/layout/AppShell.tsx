import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { GripVertical, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/shared/utils/cn';
import { useResizable } from '@/shared/hooks/useResizable';
import { SelectionLight } from '@/shared/components/SelectionLight';
import { useKbStore } from '@/shared/stores';
import { CommandPaletteProvider } from './CommandPalette';
import { CommandBar } from './CommandBar';
import { NavRail } from './NavRail';
import { StatusBar, type StatusBarReadings } from './StatusBar';

/* ──────────────────────────────────────────────────────────────
   命令式 API · 与旧 MainLayout 兼容的 CustomEvent 契约
   ────────────────────────────────────────────────────────────── */

/** 触发骑缝章（结尾时刻）：任务收尾时业务层调用 */
export function stampSeal(text = '讫'): void {
  window.dispatchEvent(new CustomEvent('kb:seal', { detail: text }));
}

/** 呼出右侧检查面板 */
export function openInspectionPanel(): void {
  window.dispatchEvent(new CustomEvent('kb:open-inspection'));
}

/** 广播任务进度（驱动冻融仪） */
export function emitTaskProgress(detail: {
  taskId?: string;
  percent: number;
  phase?: string;
  message?: string | null;
  state?: 'running' | 'error' | 'completed' | 'idle';
}): void {
  window.dispatchEvent(new CustomEvent('kb:task-progress', { detail }));
}

/* ──────────────────────────────────────────────────────────────
   区域化舞台：布局语义与旧 MainLayout 一致
   - 内容默认占满舞台（全幅）
   - sidebar（文件树）= 左侧按需滑出，⌘B / 上下文控制
   - aside（蒸馏/检查面板）= 右侧覆盖式检查面板
   ────────────────────────────────────────────────────────────── */

export interface StageRegionsValue {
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

export function useStageRegions(): StageRegionsValue {
  const ctx = useContext(StageRegionsContext);
  if (!ctx) throw new Error('useStageRegions 必须在 AppShell（MainLayout）内使用');
  return ctx;
}

export interface AppShellProps {
  /** 顶部命令条右侧操作（MainLayout 原语义） */
  header?: ReactNode;
  /** @deprecated 与 header 等价，兼容既有页面 */
  headerActions?: ReactNode;
  /** 左侧面板内容（文件树等）；null 不显示 */
  sidebar?: ReactNode;
  /** 全宽横幅（公告/只读提示等） */
  banner?: ReactNode;
  /** 主内容 */
  children?: ReactNode;
  /** 右侧检查面板内容 */
  aside?: ReactNode;
  /** 状态栏页面自定义内容 */
  statusbar?: ReactNode;
  /** 左侧面板初始宽度 */
  sidebarWidth?: number;
  /** 右侧面板初始宽度 */
  asideWidth?: number;
  /** 是否显示左侧导航轨（默认 true） */
  navRail?: boolean;
  className?: string;
  /** 状态栏读数覆盖（冻融仪） */
  statusReadings?: Partial<StatusBarReadings>;
  /** 命令面板回调（⌘K stub） */
  onOpenPalette?: () => void;
}

/**
 * 应用外壳 v2 · 编辑室
 * 分区：纸面顶栏（命令条 + 知识库锚点 + 页面操作）
 *      → 分组侧栏导航 / 可拖拽资源栏 / 主舞台 / 可拖拽检查面板
 *      → 状态栏 + 全局递光层。
 * 命令式 API、⌘B / Esc 分层关闭、面板宽度持久化均保持原有契约。
 */
export function AppShell({
  header,
  headerActions,
  sidebar,
  banner,
  children,
  aside,
  statusbar,
  sidebarWidth: sidebarWidthProp = 300,
  asideWidth: asideWidthProp = 360,
  navRail = true,
  className,
  statusReadings,
  onOpenPalette,
}: AppShellProps) {
  const headerContent = header ?? headerActions;
  const currentKbName = useKbStore((s) => s.currentKbName);

  const [sourceOpen, setSourceOpen] = useState(Boolean(sidebar));
  const [inspectionOpen, setInspectionOpen] = useState(false);

  /* 桌面端核心交互：面板拖拽调整宽度 */
  const sidebarResize = useResizable({
    initial: sidebarWidthProp,
    min: 220,
    max: 520,
    axis: 'x',
    direction: 1,
    storageKey: 'kb:stage-left',
  });
  const asideResize = useResizable({
    initial: asideWidthProp,
    min: 280,
    max: 560,
    axis: 'x',
    direction: -1,
    storageKey: 'kb:stage-right',
  });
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
    () => ({
      sourceOpen,
      inspectionOpen,
      openSource,
      closeSource,
      toggleSource,
      openInspection,
      closeInspection,
      toggleInspection,
    }),
    [
      sourceOpen,
      inspectionOpen,
      openSource,
      closeSource,
      toggleSource,
      openInspection,
      closeInspection,
      toggleInspection,
    ],
  );

  // ⌘B：呼出/收起左侧源区域（文件树）；Esc：分层关闭（命令面板 → 检查面板 → 文件树）
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSourceOpen((v) => !v);
        return;
      }
      if (e.key === 'Escape') {
        // 命令面板最上层：由面板自己的 capture 处理，这里让路
        if (document.querySelector('[data-command-palette="open"]')) {
          return;
        }
        // 由内到外逐层关闭：先检查面板，再文件树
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

  // 页面自身命令式呼出检查面板
  useEffect(() => {
    const onOpen = () => setInspectionOpen(true);
    window.addEventListener('kb:open-inspection', onOpen);
    return () => window.removeEventListener('kb:open-inspection', onOpen);
  }, []);

  const readings: StatusBarReadings = {
    currentPlot: currentKbName,
    pendingThaw: statusReadings?.pendingThaw ?? 0,
    crackEdges: statusReadings?.crackEdges ?? 0,
    monitoring: statusReadings?.monitoring ?? 0,
  };

  return (
    <CommandPaletteProvider onOpen={onOpenPalette}>
      <StageRegionsContext.Provider value={regionValue}>
        <div className={cn('flex h-screen flex-col overflow-hidden bg-bg', className)}>
          {/* 顶栏 · 纸面 bar：命令条 + 当前知识库锚点 + 页面操作 */}
          <header className="z-sticky flex h-14 shrink-0 items-center gap-5 border-b border-border bg-bg-secondary px-5">
            <div className="order-first flex min-w-0 flex-1 items-center">
              <CommandBar left={<div className="hidden md:block" />} />
            </div>
            {currentKbName && (
              <div className="hidden shrink-0 items-center gap-2 rounded-full border border-border bg-surface px-3 py-1.5 shadow-paper-1 lg:flex">
                <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
                <span className="max-w-[180px] truncate text-caption font-medium text-text-secondary">
                  {currentKbName}
                </span>
              </div>
            )}
            {headerContent && (
              <div className="flex shrink-0 items-center gap-3">{headerContent}</div>
            )}
          </header>

          {banner && (
            <div className="z-sticky shrink-0 border-b border-border bg-bg-secondary/80">
              {banner}
            </div>
          )}

          <div className="flex min-h-0 flex-1 overflow-hidden">
            {navRail && <NavRail />}

            {/* 文件树收起：细手柄，不再是一整条色块 */}
            {sidebar && !sourceOpen && (
              <button
                type="button"
                onClick={openSource}
                className="group flex w-5 shrink-0 flex-col items-center border-r border-border bg-bg-secondary text-text-tertiary transition-colors hover:bg-surface-hover hover:text-primary"
                title="展开文件树 (⌘B)"
                aria-label="展开文件树"
              >
                <span className="mt-3 h-8 w-[3px] shrink-0 rounded-full bg-border-strong/60 transition-colors group-hover:bg-primary" />
                <ChevronRight className="mt-2 h-3.5 w-3.5 shrink-0" />
              </button>
            )}

            {sidebar && sourceOpen && (
              <>
                <div
                  className="flex shrink-0 flex-col overflow-hidden border-r border-border bg-bg-secondary paper-surface"
                  style={{ width: sidebarWidth }}
                >
                  {sidebar}
                </div>
                <div className="flex w-3 shrink-0 flex-col items-center border-r border-border bg-bg-secondary">
                  <button
                    type="button"
                    onClick={closeSource}
                    className="pressable mt-2 rounded-md p-1 text-text-tertiary hover:bg-surface-hover hover:text-primary"
                    title="收起文件树 (⌘B)"
                    aria-label="收起文件树"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <div
                    {...sidebarResize.handleProps}
                    className={cn(
                      'group flex w-full flex-1 cursor-col-resize items-center justify-center',
                      sidebarResize.isDragging && 'bg-primary/10',
                    )}
                  >
                    <GripVertical
                      className={cn(
                        'h-4 w-3 text-text-muted/50 transition-opacity group-hover:text-primary',
                        sidebarResize.isDragging ? 'opacity-100' : 'opacity-40',
                      )}
                    />
                  </div>
                </div>
              </>
            )}

            {/* 主舞台 · 纸面 */}
            <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-bg">
              {children}
            </main>

            {aside && !inspectionOpen && (
              <button
                type="button"
                onClick={openInspection}
                className="group flex w-5 shrink-0 flex-col items-center border-l border-border bg-bg-secondary text-text-tertiary transition-colors hover:bg-surface-hover hover:text-primary"
                title="展开检查面板"
                aria-label="展开检查面板"
              >
                <span className="mt-3 h-8 w-[3px] shrink-0 rounded-full bg-border-strong/60 transition-colors group-hover:bg-primary" />
                <ChevronLeft className="mt-2 h-3.5 w-3.5 shrink-0" />
              </button>
            )}

            {aside && inspectionOpen && (
              <>
                <div className="flex w-3 shrink-0 flex-col items-center border-l border-border bg-bg-secondary">
                  <div
                    {...asideResize.handleProps}
                    className={cn(
                      'group flex w-full flex-1 cursor-col-resize items-center justify-center',
                      asideResize.isDragging && 'bg-primary/10',
                    )}
                  >
                    <GripVertical
                      className={cn(
                        'h-4 w-3 text-text-muted/50 transition-opacity group-hover:text-primary',
                        asideResize.isDragging ? 'opacity-100' : 'opacity-40',
                      )}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={closeInspection}
                    className="pressable mb-2 rounded-md p-1 text-text-tertiary hover:bg-surface-hover hover:text-primary"
                    title="收起检查面板"
                    aria-label="收起检查面板"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div
                  className="flex min-h-0 shrink-0 flex-col overflow-hidden border-l border-border bg-bg-secondary"
                  style={{ width: asideWidth }}
                >
                  {aside}
                </div>
              </>
            )}
          </div>

          <StatusBar readings={readings}>{statusbar}</StatusBar>
          <SelectionLight />
        </div>
      </StageRegionsContext.Provider>
    </CommandPaletteProvider>
  );
}

AppShell.displayName = 'AppShell';

/** MainLayout 别名：保持与旧布局组件同名导出 */
export const MainLayout = AppShell;
export type MainLayoutProps = AppShellProps;
