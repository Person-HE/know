import { WorkspacePage } from '@/features/workspace';
import { GraphPage } from '@/features/graph';
import { ChatPage } from '@/features/chat';
import { DraftListPage, DraftDiffPage } from '@/features/drafts';
import { LibraryListPage, LibrarySettingsPage } from '@/features/libraries';
import { AppSettingsPage } from '@/features/settings';
import { CognitiveKernelPage } from '@/features/cognitive-kernel/CognitiveKernelPage';
import { NotFoundPage } from './pages/NotFoundPage';

/* 页面同步加载。
 *
 * 之前用 React.lazy + 预载 chunk：即使 chunk 已在缓存，Suspense 的 fallback
 * 仍会在首次进入某页时把「整窗骨架 + 转圈」盖在页面上（用户看到的就是
 * 「加载动画和页面同时出现，转完才完整」）。桌面端是本地 file:// 读取，
 * 同步加载 11 个页面模块的成本远小于一次可感知的闪烁，因此直接静态导入，
 * 路由切换不再触发任何 Suspense 边界。 */
export const LazyWorkspacePage = WorkspacePage;
export const LazyGraphPage = GraphPage;
export const LazyChatPage = ChatPage;
export const LazyDraftsPage = DraftListPage;
export const LazyDraftDiffPage = DraftDiffPage;
export const LazyLibrariesPage = LibraryListPage;
export const LazyLibrarySettingsPage = LibrarySettingsPage;
export const LazySettingsPage = AppSettingsPage;
export const LazyCognitiveKernelPage = CognitiveKernelPage;
export const LazyNotFoundPage = NotFoundPage;
