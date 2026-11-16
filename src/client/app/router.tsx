import { createHashRouter, Navigate, Outlet, useLocation } from 'react-router-dom';
import { PageTransition } from '@/ui';
import { ROUTES } from '@/shared/constants/routes';
import { KbRequiredGuard } from './guards';
import {
  LazyWorkspacePage,
  LazyGraphPage,
  LazyChatPage,
  LazyDraftsPage,
  LazyDraftDiffPage,
  LazyLibrariesPage,
  LazyLibrarySettingsPage,
  LazySettingsPage,
  LazyCognitiveKernelPage,
  LazyNotFoundPage,
} from './lazyPages';

/**
 * 路由外壳：页面同步加载，不存在 Suspense 边界。
 * 旧实现的 fallback（骨架 + 「加载中」转圈套一层 AppShell）会在每次首次进页时
 * 与页面内容同屏出现，用户看到的就是「转圈转完才完整」。这里直接去掉。
 */
function RouterShell() {
  const location = useLocation();
  return (
    <PageTransition routeKey={location.pathname}>
      <Outlet />
    </PageTransition>
  );
}

function KbRoute() {
  return (
    <KbRequiredGuard>
      <Outlet />
    </KbRequiredGuard>
  );
}

const routes: Parameters<typeof createHashRouter>[0] = [
  {
    path: ROUTES.ROOT,
    element: <RouterShell />,
    children: [
      { index: true, element: <Navigate to={ROUTES.WORKSPACE} replace /> },
      {
        element: <KbRoute />,
        children: [
          { path: ROUTES.WORKSPACE, element: <LazyWorkspacePage /> },
          { path: ROUTES.GRAPH, element: <LazyGraphPage /> },
          { path: ROUTES.CHAT, element: <LazyChatPage /> },
          { path: ROUTES.DRAFTS, element: <LazyDraftsPage /> },
          { path: ROUTES.DRAFT_DETAIL, element: <LazyDraftDiffPage /> },
        ],
      },
      // 旧「个人画像 / 标签管理 / 认知全景 / 主题册」已整体下线，
      // 认知碎片录入并入「认知内核 → 个人知识库」。旧书签统一重定向，不 404。
      { path: ROUTES.PROFILE, element: <Navigate to={ROUTES.COGNITIVE_KERNEL} replace /> },
      { path: ROUTES.PROFILE_ONBOARDING, element: <Navigate to={ROUTES.COGNITIVE_KERNEL} replace /> },
      { path: ROUTES.KB_LIST, element: <LazyLibrariesPage /> },
      { path: 'kb', element: <Navigate to={ROUTES.KB_LIST} replace /> },
      { path: ROUTES.KB_SETTINGS, element: <LazyLibrarySettingsPage /> },
      { path: ROUTES.COGNITIVE_KERNEL, element: <LazyCognitiveKernelPage /> },
      { path: ROUTES.PERSONAL_DISTILL, element: <Navigate to={ROUTES.COGNITIVE_KERNEL} replace /> },
      { path: ROUTES.COGNITIVE_SYSTEM, element: <Navigate to={ROUTES.COGNITIVE_KERNEL} replace /> },
      { path: ROUTES.SETTINGS, element: <LazySettingsPage /> },
      { path: '*', element: <LazyNotFoundPage /> },
    ],
  },
];

const router = createHashRouter(routes);
export default router;
