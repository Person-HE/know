import { lazy } from 'react';

// React.lazy 默认读取动态导入模块的 `default` 导出；各页面仅暴露命名导出，
// 故在此统一映射为 { default: XxxPage }，避免每个页面额外写 export default。
export const LazyWorkspacePage = lazy(() =>
  import('@/pages/workspace/WorkspacePage').then((m) => ({ default: m.WorkspacePage })),
);
export const LazyGraphPage = lazy(() =>
  import('@/pages/graph/GraphPage').then((m) => ({ default: m.GraphPage })),
);
export const LazyChatPage = lazy(() =>
  import('@/pages/chat/ChatPage').then((m) => ({ default: m.ChatPage })),
);
export const LazyDraftsPage = lazy(() =>
  import('@/pages/draft/DraftListPage').then((m) => ({ default: m.DraftListPage })),
);
export const LazyDraftDiffPage = lazy(() =>
  import('@/pages/draft/DraftDiffPage').then((m) => ({ default: m.DraftDiffPage })),
);
export const LazyProfilePage = lazy(() =>
  import('@/pages/profile/ProfilePage').then((m) => ({ default: m.ProfilePage })),
);
export const LazyProfileOnboardingPage = lazy(() =>
  import('@/pages/profile/ProfileOnboardingPage').then((m) => ({
    default: m.ProfileOnboardingPage,
  })),
);
// KbListPage 使用 export default，直接透传即可
export const LazyKbListPage = lazy(() =>
  import('@/pages/kb-manage/KbListPage').then((m) => ({ default: m.default })),
);
export const LazyKbSettingsPage = lazy(() =>
  import('@/pages/kb-manage/KbSettingsPage').then((m) => ({ default: m.KbSettingsPage })),
);
export const LazyAppSettingsPage = lazy(() =>
  import('@/pages/kb-manage/AppSettingsPage').then((m) => ({ default: m.AppSettingsPage })),
);
export const LazyPersonalDistillPage = lazy(() =>
  import('@/pages/kb-manage/PersonalDistillPage').then((m) => ({ default: m.PersonalDistillPage })),
);
export const LazyNotFoundPage = lazy(() =>
  import('@/pages/system/NotFoundPage').then((m) => ({ default: m.NotFoundPage })),
);
