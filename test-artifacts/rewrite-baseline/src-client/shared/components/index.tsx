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
import { CommandPaletteProvider } from '@/app/layout/CommandPalette';
import { CommandBar } from '@/app/layout/CommandBar';
import { NavRail } from '@/app/layout/NavRail';
import { StatusBar, type StatusBarReadings } from '@/app/layout/StatusBar';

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
 * 应用外壳：忠实移植旧 MainLayout 三区骨架
 * Header（命令条）+ NavRail/Sidebar/Main/Aside + StatusBar（冻融仪 + SealStamp）
 * 视觉 token 使用冻融 ice/melt，信息架构不变。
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
        <div className={cn('flex h-screen flex-col overflow-hidden bg-bg grain-overlay', className)}>
          {/* 顶栏：命令条（MainLayout AppHeader 语义） */}
          <header className="z-sticky flex h-16 shrink-0 items-center border-b border-border bg-surface seam-line-b grain-overlay px-6">
            <div className="flex h-full w-full items-center gap-4">
              {/* 命令优先：全局命令条常驻首位 */}
              <div className="order-first flex min-w-0 flex-1 items-center">
                <CommandBar left={<div className="hidden md:block" />} />
              </div>
              {/* 页面各自的操作收敛到右侧 */}
              {headerContent && (
                <div className="ml-4 flex shrink-0 items-center gap-4">{headerContent}</div>
              )}
            </div>
          </header>

          {banner && (
            <div className="z-sticky shrink-0 border-b border-border bg-surface seam-line-b">
              {banner}
            </div>
          )}

          <div className="flex flex-1 overflow-hidden">
            {navRail && <NavRail />}

            {/* 文件树收起时的展开按钮 */}
            {sidebar && !sourceOpen && (
              <button
                type="button"
                onClick={openSource}
                className="flex shrink-0 flex-col items-center border-r border-border bg-surface px-1 py-3 text-text-tertiary transition-colors hover:bg-surface-hover hover:text-melt-600"
                title="展开文件树 (⌘B)"
                aria-label="展开文件树"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            )}

            {/* 左侧源区域（文件树）：常驻 flex 布局，与主内容并排 */}
            {sidebar && sourceOpen && (
              <>
                <div
                  className="flex shrink-0 flex-col overflow-hidden bg-bg-subtle seam-line-r shadow-sm"
                  style={{ width: sidebarWidth }}
                >
                  {sidebar}
                </div>
                {/* 分割条：关闭按钮（上）和拖拽区域（下）完全分离 */}
                <div className="flex w-6 shrink-0 flex-col items-center border-r border-border bg-surface">
                  <button
                    type="button"
                    onClick={closeSource}
                    className="mt-2 rounded p-1 text-text-tertiary transition-colors hover:bg-surface-hover hover:text-melt-600"
                    title="收起文件树 (⌘B)"
                    aria-label="收起文件树"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <div
                    {...sidebarResize.handleProps}
                    className={cn(
                      'flex w-full flex-1 cursor-col-resize items-center justify-center',
                      sidebarResize.isDragging && 'bg-melt-500/10',
                    )}
                  >
                    <GripVertical
                      className={cn(
                        'h-4 w-4 text-text-muted transition-opacity',
                        sidebarResize.isDragging ? 'opacity-100' : 'opacity-60',
                      )}
                    />
                  </div>
                </div>
              </>
            )}

            {/* 主舞台：内容区始终可见，不受文件树遮挡 */}
            <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-bg">{children}</main>

            {/* 检查面板收起时的展开按钮 */}
            {aside && !inspectionOpen && (
              <button
                type="button"
                onClick={openInspection}
                className="flex shrink-0 flex-col items-center border-l border-border bg-surface px-1 py-3 text-text-tertiary transition-colors hover:bg-surface-hover hover:text-melt-600"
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
                <div className="flex w-6 shrink-0 flex-col items-center border-l border-border bg-surface">
                  <div
                    {...asideResize.handleProps}
                    className={cn(
                      'flex w-full flex-1 cursor-col-resize items-center justify-center',
                      asideResize.isDragging && 'bg-melt-500/10',
                    )}
                  >
                    <GripVertical
                      className={cn(
                        'h-4 w-4 text-text-muted transition-opacity',
                        asideResize.isDragging ? 'opacity-100' : 'opacity-60',
                      )}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={closeInspection}
                    className="mb-2 rounded p-1 text-text-tertiary transition-colors hover:bg-surface-hover hover:text-melt-600"
                    title="收起检查面板"
                    aria-label="收起检查面板"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
                <div
                  className="flex shrink-0 flex-col overflow-hidden bg-bg-subtle seam-line-l shadow-sm grain-overlay"
                  style={{ width: asideWidth }}
                >
                  {aside}
                </div>
              </>
            )}
          </div>

          {/* 状态栏 · 冻融仪 + SealStamp（MainLayout footer 语义） */}
          <StatusBar readings={readings}>{statusbar}</StatusBar>

          {/* 递火透光走线 —— 唯一极端夸张表达层 */}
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

// 2026-11-09 源码恢复：补充被截断的子组件 re-export（子组件目录均在，仅汇总文件缺失导出）。
export * from './CostConfirmDialog';
export * from './DiskWarningBanner';
export * from './DistillCard';
export * from './DocumentEditor';
export * from './FileIcon';
export * from './FilePreview';
export * from './FileTree';
export * from './GraphCanvas';
export * from './KbSwitcher';
export * from './ReadonlyGuard';
export * from './SelectionLight';
export * from './TaskProgressPanel';
export * from './cognition';
