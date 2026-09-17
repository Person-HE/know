import type { ReactNode } from 'react';

/**
 * Stage 区域状态：与旧 MainLayout 对齐的 sourceOpen / inspectionOpen API。
 * 布局本体已内联进 AppShell（MainLayout 忠实移植）；此文件保留导出以兼容既有 import。
 */
export { useStageRegions } from './AppShell';

// 保留类型名，便于外部引用
export type StageRegionsValue = {
  sourceOpen: boolean;
  inspectionOpen: boolean;
  openSource: () => void;
  closeSource: () => void;
  toggleSource: () => void;
  openInspection: () => void;
  closeInspection: () => void;
  toggleInspection: () => void;
};

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface StageProps {
  /** @deprecated 使用 AppShell 的 sidebar / aside / statusbar */
}

/** @deprecated 布局已内联进 AppShell；此占位保证旧 import 不炸 */
export function Stage({ children }: { children?: ReactNode }) {
  return <>{children}</>;
}

Stage.displayName = 'Stage';
