/* v2 · 共享组件统一出口
   此前本文件内嵌了一整份旧 AppShell 实现（与 @/app/layout/AppShell.tsx 重复），
   已清理：页面外壳只有一套，命令式 API 一律从 @/app/layout/AppShell 导入。 */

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
