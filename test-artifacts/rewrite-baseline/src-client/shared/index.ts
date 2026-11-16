/**
 * Shared client layer for the Know desktop app.
 *
 * Layout:
 *   api/        axios client, React Query, domain APIs
 *   types/      ApiResponse + domain models + kbBridge ambient types
 *   stores/     zustand stores (kb selection, theme, draft badge)
 *   hooks/      useKbWritable, useResizable, useTaskProgress, useTheme
 *   utils/      cn, error messages, formatters, markdown, notify
 *   constants/  UI routes + limits
 *   components/ business components (FileTree, FilePreview, GraphCanvas, …)
 *
 * Contracts:
 * - All API path `kbId` params are `number`. Backend DTO fields that still
 *   serialize kbId as string (`AIDraft.kbId`, `TaskPayload.kbId`, `ChatSession.kbId`)
 *   keep the server shape; convert at the edge.
 * - UI routes use `/libraries/*`; HTTP APIs stay `/knowledge-bases/*`.
 * - Mount exactly one sonner `<Toaster />` (see renderer main.tsx).
 * - Vite alias: `@` → `src/client`, so consumers import `@/shared/...`.
 */

// Types
export type * from './types';
// Electron IPC contract lives in src/shared/ipc (single source for main/preload/client)
export type { KbBridgeApi } from '../../shared/ipc';

// API
export {
  client,
  bootstrapToken,
  refreshLocalToken,
  queryClient,
  kbKeys,
  documentKeys,
  taskKeys,
  graphKeys,
  chatKeys,
  draftKeys,
  profileKeys,
  systemKeys,
  kbApi,
  documentApi,
  taskApi,
  chatApi,
  costApi,
  distillApi,
  personalDistillApi,
  graphApi,
  draftApi,
  profileApi,
  systemApi,
} from './api';
export type * from './api';

// Stores
export { useKbStore, useThemeStore, useDraftBadgeStore } from './stores';
export type { ThemeMode, ResolvedTheme } from './stores';

// Hooks
export { useKbWritable, useResizable, useTaskProgress, useTheme } from './hooks';
export type { KbWritableResult, ResizableOptions, ResizableState, UseThemeResult } from './hooks';

// Utils
export {
  cn,
  errorMessage,
  fileExt,
  isEditableExt,
  formatBytes,
  formatDate,
  formatDateShort,
  formatDuration,
  timeAgo,
  renderMarkdown,
  isMarkdownExt,
  notifyError,
  notifySuccess,
  truncate,
} from './utils';

// Constants
export { ROUTES, LIMITS } from './constants';
export type { RoutePath } from './constants';

// Business components — use `@/shared/components/...` directly.
// Do not star-export here: FileTree also exports TreeNode (clashes with types).

