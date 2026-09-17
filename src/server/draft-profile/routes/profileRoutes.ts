// src/server/draft-profile/routes/profileRoutes.ts
import { Router } from 'express';
import { validateMiddleware } from '../../common/index';
import {
  startOnboardingSchema,
  submitRoundSchema,
  answerFollowUpSchema,
  createTopicSchema,
  listTopicsSchema,
  mergeTopicSchema,
} from '../dto/requests';
import type { ProfileController } from '../controllers/ProfileController';
import type { CaptureController } from '../controllers/CaptureController';

export function buildProfileRouter(
  profileController: ProfileController,
  captureController: CaptureController,
): Router {
  const router = Router();

  // 注意：不可写成 '/profile:onboarding:start' 这类相邻冒号写法。
  // path-to-regexp 会把 `:onboarding:start` 解析成两个连续参数，且 `:onboarding`
  // 变成了惰性贪婪段 —— 实测 `/profile:onboarding:round`、`...:finalize`、`...:reset`
  // 三个请求全部被上面第一条 `/profile:onboarding:start` 抢先匹配，
  // 导致 onboarding 除「开始」外的三个接口从未真正可用。改用标准嵌套路径。
  router.get('/profile', profileController.getHandler);
  router.post('/profile/onboarding/start', validateMiddleware(startOnboardingSchema, 'body'), profileController.startOnboardingHandler);
  router.post('/profile/onboarding/round', validateMiddleware(submitRoundSchema, 'body'), profileController.submitRoundHandler);
  router.post('/profile/onboarding/finalize', profileController.finalizeHandler);
  router.post('/profile/onboarding/reset', profileController.resetHandler);
  router.put('/profile/tags', profileController.updateTagsHandler);
  // 同理不可写成 '/profile:cognitions/:cogId:answer'：`:cogId:answer` 会被拆成两个参数，
  // 惰性匹配下 req.params.cogId 只取到 1 个字符，查询恒为 DPB404。
  router.post('/profile/cognitions/:cogId/answer', validateMiddleware(answerFollowUpSchema, 'body'), profileController.followUpHandler);

  // ── 个人认知沉淀（M9）：覆盖矩阵 + 主题册 ──
  router.get('/profile/coverage', captureController.coverageHandler);
  router.get('/profile/topics', validateMiddleware(listTopicsSchema, 'query'), captureController.listTopicsHandler);
  router.post('/profile/topics', validateMiddleware(createTopicSchema, 'body'), captureController.createTopicHandler);
  router.post('/profile/topics/:topicId/merge', validateMiddleware(mergeTopicSchema, 'body'), captureController.mergeTopicHandler);

  return router;
}
