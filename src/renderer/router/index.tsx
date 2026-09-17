import { createHashRouter } from 'react-router-dom';
import App from '@/App';
import {
  LazyWorkspacePage,
  LazyGraphPage,
  LazyChatPage,
  LazyDraftsPage,
  LazyDraftDiffPage,
  LazyProfilePage,
  LazyProfileOnboardingPage,
  LazyKbListPage,
  LazyKbSettingsPage,
  LazyAppSettingsPage,
  LazyPersonalDistillPage,
  LazyNotFoundPage,
} from './lazyPages';
import { KbRequiredGuard } from './guards';
import { ROUTES } from '@/constants/routes';

/** 包装需要当前知识库的页面 */
function withKbRequired(Component: React.ReactNode) {
  return <KbRequiredGuard>{Component}</KbRequiredGuard>;
}

const routes: Parameters<typeof createHashRouter>[0] = [
  {
    path: ROUTES.ROOT,
    element: <App />,
    children: [
      { index: true, element: <LazyNotFoundPage /> },
      { path: ROUTES.WORKSPACE, element: withKbRequired(<LazyWorkspacePage />) },
      { path: ROUTES.GRAPH, element: withKbRequired(<LazyGraphPage />) },
      { path: ROUTES.CHAT, element: withKbRequired(<LazyChatPage />) },
      { path: ROUTES.DRAFTS, element: withKbRequired(<LazyDraftsPage />) },
      { path: ROUTES.DRAFT_DETAIL, element: withKbRequired(<LazyDraftDiffPage />) },
      { path: ROUTES.PROFILE, element: <LazyProfilePage /> },
      { path: ROUTES.PROFILE_ONBOARDING, element: <LazyProfileOnboardingPage /> },
      { path: ROUTES.KB_LIST, element: <LazyKbListPage /> },
      { path: ROUTES.KB_SETTINGS, element: <LazyKbSettingsPage /> },
      { path: ROUTES.PERSONAL_DISTILL, element: <LazyPersonalDistillPage /> },
      { path: ROUTES.SETTINGS, element: <LazyAppSettingsPage /> },
      { path: '*', element: <LazyNotFoundPage /> },
    ],
  },
];

const router = createHashRouter(routes);
export default router;
