/**
 * Business components shared across client feature pages.
 * All imports resolve via `@/shared` and `@/ui` — no renderer paths.
 */

export { FileIcon } from './FileIcon';
export type { FileIconProps } from './FileIcon';

export { FileTree } from './FileTree';
export type { FileTreeProps, TreeNode } from './FileTree';

export { FilePreview } from './FilePreview';
export type { FilePreviewProps } from './FilePreview';

export { DocumentEditor } from './DocumentEditor';
export type { DocumentEditorProps } from './DocumentEditor';

export { DistillCard } from './DistillCard';
export type { DistillCardProps } from './DistillCard';

export { TaskProgressPanel } from './TaskProgressPanel';
export type { TaskProgressPanelProps } from './TaskProgressPanel';

export { CostConfirmDialog } from './CostConfirmDialog';
export type { CostConfirmDialogProps } from './CostConfirmDialog';

export { KbSwitcher } from './KbSwitcher';
export type { KbSwitcherProps } from './KbSwitcher';

export { DiskWarningBanner } from './DiskWarningBanner';
export type { DiskWarningBannerProps } from './DiskWarningBanner';

export { ReadonlyGuard } from './ReadonlyGuard';
export type { ReadonlyGuardProps } from './ReadonlyGuard';

export { GraphCanvas } from './GraphCanvas';
export type { GraphCanvasProps } from './GraphCanvas';

// Cognition (M9) — profile feature shared components
export {
  CoverageMap,
  CaptureComposer,
  RefineChat,
  CognitionPrelude,
  CognitionLayersPanel,
  parseCognitionLayers,
  hasAnyLayer,
  TopicCard,
  CATEGORY_LABELS,
  DOMAIN_LABELS,
  GOAL_LABELS,
  TOPIC_STATUS_LABELS,
  CATEGORY_ORDER,
  DOMAIN_ORDER,
} from './cognition';
export type { CaptureHit } from './cognition';

export { SelectionLight, revealFromTo } from './SelectionLight';
export type { Rect, RevealPayload } from './SelectionLight';
