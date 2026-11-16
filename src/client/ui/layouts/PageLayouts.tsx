import type { ReactNode } from 'react';
import { cn } from '@/shared/utils/cn';

/* ══════════════════════════════════════════════════════════════
   v2 · 五种页面骨架
   8 屏只允许从这五种骨架派生，禁止逐屏手写 flex 布局散件。
   所有骨架都遵守：header 固定 / 中间 min-h-0 可滚动 / 底栏固定，
   不会出现「内容把容器撑破」或「大片无锚点空白」。
   ══════════════════════════════════════════════════════════════ */

export interface ShellSlots {
  header?: ReactNode;
  footer?: ReactNode;
  className?: string;
  /** 内容区是否允许整屏滚动（默认内部各栏自滚） */
  scrollBody?: boolean;
}

/* ── 1. Explorer · 三栏资源管理器 ─────────────────────────────── */
export interface ExplorerLayoutProps extends ShellSlots {
  /** 左侧导航树 */
  sidebar: ReactNode;
  /** 中间主内容 */
  main: ReactNode;
  /** 右侧检查面板（可空） */
  inspector?: ReactNode;
  sidebarWidth?: string;
  inspectorWidth?: string;
  sidebarClassName?: string;
  mainClassName?: string;
  inspectorClassName?: string;
}

export function ExplorerLayout({
  header,
  footer,
  sidebar,
  main,
  inspector,
  sidebarWidth = '260px',
  inspectorWidth = '300px',
  className,
  sidebarClassName,
  mainClassName,
  inspectorClassName,
}: ExplorerLayoutProps) {
  return (
    <div className={cn('flex h-full min-h-0 flex-col bg-bg', className)}>
      {header}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside
          style={{ width: sidebarWidth }}
          className={cn(
            'kb-scrollbar-thin shrink-0 overflow-y-auto border-r border-border bg-bg-secondary',
            sidebarClassName,
          )}
        >
          {sidebar}
        </aside>
        <main className={cn('kb-scrollbar-thin min-w-0 flex-1 overflow-auto bg-bg', mainClassName)}>
          {main}
        </main>
        {inspector && (
          <aside
            style={{ width: inspectorWidth }}
            className={cn(
              'kb-scrollbar-thin shrink-0 overflow-y-auto border-l border-border bg-bg-secondary',
              inspectorClassName,
            )}
          >
            {inspector}
          </aside>
        )}
      </div>
      {footer}
    </div>
  );
}

/* ── 2. Conversation · 会话 / 消息 / 引用 ─────────────────────── */
export interface ConversationLayoutProps extends ShellSlots {
  sessionRail?: ReactNode;
  messages: ReactNode;
  composer: ReactNode;
  citationsRail?: ReactNode;
  sessionRailWidth?: string;
  citationsRailWidth?: string;
  messagesClassName?: string;
}

export function ConversationLayout({
  header,
  footer,
  sessionRail,
  messages,
  composer,
  citationsRail,
  sessionRailWidth = '220px',
  citationsRailWidth = '280px',
  className,
  messagesClassName,
}: ConversationLayoutProps) {
  return (
    <div className={cn('flex h-full min-h-0 flex-col bg-bg', className)}>
      {header}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {sessionRail && (
          <aside
            style={{ width: sessionRailWidth }}
            className="kb-scrollbar-thin shrink-0 overflow-y-auto border-r border-border bg-bg-secondary"
          >
            {sessionRail}
          </aside>
        )}
        <section className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div
            className={cn(
              'kb-scrollbar-thin min-h-0 flex-1 overflow-y-auto',
              'reading-column-wide mx-auto w-full px-6 py-6',
              messagesClassName,
            )}
          >
            {messages}
          </div>
          <div className="shrink-0 border-t border-border bg-bg-secondary px-6 py-4">
            <div className="reading-column-wide mx-auto w-full">{composer}</div>
          </div>
        </section>
        {citationsRail && (
          <aside
            style={{ width: citationsRailWidth }}
            className="kb-scrollbar-thin shrink-0 overflow-y-auto border-l border-border bg-bg-secondary"
          >
            {citationsRail}
          </aside>
        )}
      </div>
      {footer}
    </div>
  );
}

/* ── 3. Canvas · 全屏画布 + 浮层工具 ──────────────────────────── */
export interface CanvasLayoutProps extends ShellSlots {
  canvas: ReactNode;
  /** 左上角浮层工具条 */
  floatingToolbar?: ReactNode;
  /** 右下角浮层（图例 / 缩放） */
  floatingLegend?: ReactNode;
  /** 覆盖在画布上的侧面板 */
  overlayPanel?: ReactNode;
  canvasClassName?: string;
}

export function CanvasLayout({
  header,
  footer,
  canvas,
  floatingToolbar,
  floatingLegend,
  overlayPanel,
  className,
  canvasClassName,
}: CanvasLayoutProps) {
  return (
    <div className={cn('flex h-full min-h-0 flex-col bg-bg', className)}>
      {header}
      <div className="relative min-h-0 flex-1 overflow-hidden crack-grid">
        <div className={cn('absolute inset-0', canvasClassName)}>{canvas}</div>
        {floatingToolbar && (
          /* 提示条固定在画布底部居中：此前压在 left-4 top-4，正好盖住
             GraphCanvas 自己的工具栏（裂隙成网/缩放/导出），按钮点不到。
             画布类页面统一「操作条占顶部、提示占底部」，两者不再重叠。 */
          <div className="pointer-events-none absolute bottom-4 left-1/2 z-sticky -translate-x-1/2 whitespace-nowrap rounded-full border border-border bg-surface/95 px-3 py-1.5 shadow-paper-1">
            {floatingToolbar}
          </div>
        )}
        {floatingLegend && (
          <div className="paper-card absolute bottom-4 right-4 z-sticky rounded-xl px-3 py-2 shadow-paper-1">
            {floatingLegend}
          </div>
        )}
        {overlayPanel && (
          <div className="paper-float absolute inset-y-4 right-4 z-sticky w-[min(360px,40vw)] overflow-hidden rounded-xl">
            {overlayPanel}
          </div>
        )}
      </div>
      {footer}
    </div>
  );
}

/* ── 4. List · 筛选 / 列表 / 详情 ─────────────────────────────── */
export interface ListLayoutProps extends ShellSlots {
  toolbar?: ReactNode;
  list: ReactNode;
  detail?: ReactNode;
  detailWidth?: string;
  listClassName?: string;
  detailClassName?: string;
  /** 内容最大宽度，避免超宽屏列表拉成一条线 */
  maxWidth?: string;
}

export function ListLayout({
  header,
  footer,
  toolbar,
  list,
  detail,
  detailWidth = '360px',
  className,
  listClassName,
  detailClassName,
  maxWidth = '1400px',
}: ListLayoutProps) {
  return (
    <div className={cn('flex h-full min-h-0 flex-col bg-bg', className)}>
      {header}
      <div
        className="mx-auto flex w-full min-h-0 flex-1 flex-col gap-4 px-6 py-5"
        style={{ maxWidth }}
      >
        {toolbar && <div className="shrink-0">{toolbar}</div>}
        <div className="flex min-h-0 flex-1 gap-4 overflow-hidden">
          <div
            className={cn(
              'paper-card kb-scrollbar-thin min-w-0 flex-1 overflow-auto',
              listClassName,
            )}
          >
            {list}
          </div>
          {detail && (
            <div
              style={{ width: detailWidth }}
              className={cn(
                'paper-card kb-scrollbar-thin shrink-0 overflow-auto',
                detailClassName,
              )}
            >
              {detail}
            </div>
          )}
        </div>
      </div>
      {footer}
    </div>
  );
}

/* ── 5. Form · 分区表单 + 侧边说明 ────────────────────────────── */
export interface FormLayoutProps extends ShellSlots {
  /** 主表单（内部用 FormSection 分区） */
  form: ReactNode;
  /** 右侧说明 / 帮助 / 预览 */
  aside?: ReactNode;
  asideWidth?: string;
  /** 底部操作条（保存 / 取消） */
  actions?: ReactNode;
  maxWidth?: string;
  formClassName?: string;
}

export function FormLayout({
  header,
  footer,
  form,
  aside,
  asideWidth = '280px',
  actions,
  className,
  formClassName,
  maxWidth = '1200px',
}: FormLayoutProps) {
  return (
    <div className={cn('flex h-full min-h-0 flex-col bg-bg', className)}>
      {header}
      <div
        className="kb-scrollbar-thin min-h-0 flex-1 overflow-y-auto px-6 py-6"
      >
        <div className="mx-auto flex w-full gap-6" style={{ maxWidth }}>
          <div className={cn('min-w-0 flex-1 space-y-5', formClassName)}>{form}</div>
          {aside && (
            <aside
              style={{ width: asideWidth }}
              className="hidden shrink-0 lg:block"
            >
              <div className="sticky top-2 space-y-4">{aside}</div>
            </aside>
          )}
        </div>
      </div>
      {actions && (
        <div className="shrink-0 border-t border-border bg-bg-secondary px-6 py-3">
          <div className="mx-auto flex w-full items-center justify-end gap-2" style={{ maxWidth }}>
            {actions}
          </div>
        </div>
      )}
      {footer}
    </div>
  );
}

/* ── FormSection · 表单分区 ───────────────────────────────────── */
export function FormSection({
  title,
  description,
  eyebrow,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  eyebrow?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('paper-card rounded-xl px-5 py-5', className)}>
      {eyebrow && <div className="editorial-label mb-1.5 text-caption">{eyebrow}</div>}
      <h2 className="text-h3 font-semibold text-text">{title}</h2>
      {description && (
        <p className="mt-1.5 text-body-sm leading-relaxed text-text-secondary">{description}</p>
      )}
      <div className="mt-5 space-y-4">{children}</div>
    </section>
  );
}

/* ── FieldRow · 标签 + 控件 + 帮助 ────────────────────────────── */
export function FieldRow({
  label,
  htmlFor,
  hint,
  children,
  className,
}: {
  label: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="text-body-sm font-medium text-text">
        {label}
      </label>
      {children}
      {hint && <p className="text-caption leading-relaxed text-text-tertiary">{hint}</p>}
    </div>
  );
}
