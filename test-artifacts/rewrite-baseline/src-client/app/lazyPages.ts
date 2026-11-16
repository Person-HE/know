import { lazy } from 'react';

// React.lazy 默认读取动态导入模块的 `default` 导出；各页面仅暴露命名导出，
// 故在此统一映射为 { default: XxxPage }。
//
// 关键：import() 的 Promise 在「本模块求值时」就创建并发出请求，而不是等到
// 首次渲染该路由才发起。router.tsx 在应用启动时引入本模块，等于开机即并行
// 预载全部页面 chunk——点击任何页面（含会话内首次进入）时模块已在缓存中，
// 不会再出现「整窗被 Suspense fallback 替换 → 页面闪现」的全局闪烁。
const pWorkspace = import('@/features/workspace').then((m) => ({ default: m.WorkspacePage }));
const pGraph = import('@/features/graph').then((m) => ({ default: m.GraphPage }));
const pChat = import('@/features/chat').then((m) => ({ default: m.ChatPage }));
const pDrafts = import('@/features/drafts').then((m) => ({
  default: m.DraftListPage,
}));
const pDraftDiff = import('@/features/drafts').then((m) => ({ default: m.DraftDiffPage }));
const pProfile = import('@/features/profile').then((m) => ({ default: m.ProfilePage }));
const pProfileOnboarding = import('@/features/profile').then((m) => ({
  default: m.ProfileOnboardingPage,
}));
const pLibraries = import('@/features/libraries').then((m) => ({ default: m.LibraryListPage }));
const pLibrarySettings = import('@/features/libraries').then((m) => ({
  default: m.LibrarySettingsPage,
}));
const pSettings = import('@/features/settings').then((m) => ({ default: m.AppSettingsPage }));
const pPersonalDistill = import('@/pages/personal-distill/PersonalDistillPage').then((m) => ({
  default: m.PersonalDistillPage,
}));
const pCognitiveSystem = import('@/features/cognitive-system/CognitiveSystemPage').then((m) => ({
  default: m.CognitiveSystemPage,
}));
const pNotFound = import('./pages/NotFoundPage').then((m) => ({ default: m.NotFoundPage }));

export const LazyWorkspacePage = lazy(() => pWorkspace);
export const LazyGraphPage = lazy(() => pGraph);
export const LazyChatPage = lazy(() => pChat);
export const LazyDraftsPage = lazy(() => pDrafts);
export const LazyDraftDiffPage = lazy(() => pDraftDiff);
export const LazyProfilePage = lazy(() => pProfile);
export const LazyProfileOnboardingPage = lazy(() => pProfileOnboarding);
export const LazyLibrariesPage = lazy(() => pLibraries);
export const LazyLibrarySettingsPage = lazy(() => pLibrarySettings);
export const LazySettingsPage = lazy(() => pSettings);
export const LazyPersonalDistillPage = lazy(() => pPersonalDistill);
export const LazyCognitiveSystemPage = lazy(() => pCognitiveSystem);
export const LazyNotFoundPage = lazy(() => pNotFound);
