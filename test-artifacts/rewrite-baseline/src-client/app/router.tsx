import { Suspense } from 'react';
import { createHashRouter, Navigate, Outlet } from 'react-router-dom';
import { Spinner } from '@/ui/Spinner';
import { ROUTES } from '@/shared/constants/routes';
import { KbRequiredGuard } from './guards';
import { AppShell } from './layout/AppShell';
import {
  LazyWorkspacePage,
  LazyGraphPage,
  LazyChatPage,
  LazyDraftsPage,
  LazyDraftDiffPage,
  LazyProfilePage,
  LazyProfileOnboardingPage,
  LazyLibrariesPage,
  LazyLibrarySettingsPage,
  LazySettingsPage,
  LazyPersonalDistillPage,
  LazyCognitiveSystemPage,
  LazyNotFoundPage,
} from './lazyPages';

function RouterShell() {
  return (
    <Suspense
      fallback={
        // fallback 也套一层 AppShell：即便某次导航短暂挂起，顶栏/导航轨/状态栏
        // 依旧在场，不会出现「整窗清空 → 页面闪现」的全局闪烁
        <AppShell>
          <div className="flex h-full items-center justify-center">
            <Spinner className="h-6 w-6 text-text-tertiary" label="加载中" />
          </div>
        </AppShell>
      }
    >
      <Outlet />
    </Suspense>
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
      { path: ROUTES.PROFILE, element: <LazyProfilePage /> },
      { path: ROUTES.PROFILE_ONBOARDING, element: <LazyProfileOnboardingPage /> },
      { path: ROUTES.KB_LIST, element: <LazyLibrariesPage /> },
      { path: 'kb', element: <Navigate to={ROUTES.KB_LIST} replace /> },
      { path: ROUTES.KB_SETTINGS, element: <LazyLibrarySettingsPage /> },
      { path: ROUTES.PERSONAL_DISTILL, element: <LazyPersonalDistillPage /> },
      { path: ROUTES.COGNITIVE_SYSTEM, element: <LazyCognitiveSystemPage /> },
      { path: ROUTES.SETTINGS, element: <LazySettingsPage /> },
      { path: '*', element: <LazyNotFoundPage /> },
    ],
  },
];

const router = createHashRouter(routes);
export default router;
