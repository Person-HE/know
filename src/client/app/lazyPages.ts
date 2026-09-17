import { lazy } from 'react';

// React.lazy 默认读取动态导入模块的 `default` 导出；各页面仅暴露命名导出，
// 故在此统一映射为 { default: XxxPage }。
export const LazyWorkspacePage = lazy(() =>
  import('@/features/workspace').then((m) => ({ default: m.WorkspacePage })),
);
export const LazyGraphPage = lazy(() =>
  import('@/features/graph').then((m) => ({ default: m.GraphPage })),
);
export const LazyChatPage = lazy(() =>
  import('@/features/chat').then((m) => ({ default: m.ChatPage })),
);
export const LazyDraftsPage = lazy(() =>
  import('@/features/drafts').then((m) => ({ default: m.DraftListPage })),
);
export const LazyDraftDiffPage = lazy(() =>
  import('@/features/drafts').then((m) => ({ default: m.DraftDiffPage })),
);
export const LazyProfilePage = lazy(() =>
  import('@/features/profile').then((m) => ({ default: m.ProfilePage })),
);
export const LazyProfileOnboardingPage = lazy(() =>
  import('@/features/profile').then((m) => ({ default: m.ProfileOnboardingPage })),
);
export const LazyLibrariesPage = lazy(() =>
  import('@/features/libraries').then((m) => ({ default: m.LibraryListPage })),
);
export const LazyLibrarySettingsPage = lazy(() =>
  import('@/features/libraries').then((m) => ({ default: m.LibrarySettingsPage })),
);
export const LazySettingsPage = lazy(() =>
  import('@/features/settings').then((m) => ({ default: m.AppSettingsPage })),
);
export const LazyPersonalDistillPage = lazy(() =>
  import('@/pages/personal-distill/PersonalDistillPage').then((m) => ({
    default: m.PersonalDistillPage,
  })),
);
export const LazyNotFoundPage = lazy(() =>
  import('./pages/NotFoundPage').then((m) => ({ default: m.NotFoundPage })),
);
