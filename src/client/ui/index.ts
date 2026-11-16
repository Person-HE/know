export { Button } from './Button';
export type { ButtonProps, ButtonVariant, ButtonSize } from './Button';

export { Input } from './Input';
export type { InputProps } from './Input';

export { Textarea } from './Textarea';
export type { TextareaProps } from './Textarea';

export { Select } from './Select';
export type { SelectProps } from './Select';

export { Modal, Dialog } from './Modal';
export type { ModalProps } from './Modal';

export { Badge } from './Badge';
export type { BadgeTone } from './Badge';

export { Spinner } from './Spinner';
export type { SpinnerProps } from './Spinner';

export { ProgressBar } from './ProgressBar';

export { EmptyState } from './EmptyState';
export type { EmptyStateProps, EmptyStateStep } from './EmptyState';

export { Tooltip } from './Tooltip';
export type { TooltipProps } from './Tooltip';

export { Kbd } from './Kbd';

export { Toggle } from './Toggle';
export type { ToggleProps } from './Toggle';

export { Tabs, useTabs } from './Tabs';
export type { TabsProps, TabItem } from './Tabs';

export { ScrollArea } from './ScrollArea';
export type { ScrollAreaProps } from './ScrollArea';

/* v2 · 复合组件层 */
export {
  PageHeader, Panel, DataTable, Sheet, SplitPane,
  StatusPill, MetricCard, SectionHeader, Toolbar, Skeleton,
} from './composites';
export type {
  PageHeaderProps, PanelProps, DataColumn, DataTableProps,
  SheetProps, SplitPaneProps, StatusTone,
} from './composites';

/* v2 · 五种页面骨架 */
export {
  ExplorerLayout, ConversationLayout, CanvasLayout, ListLayout,
  FormLayout, FormSection, FieldRow,
} from './layouts';
export type {
  ShellSlots, ExplorerLayoutProps, ConversationLayoutProps,
  CanvasLayoutProps, ListLayoutProps, FormLayoutProps,
} from './layouts';

/* v2 · motion 13 动效体系（统一 reduced-motion 处理） */
export {
  PageTransition, StaggerGrid, StaggerCard, StaggerList, StaggerListItem,
} from './motion';
