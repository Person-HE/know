// src/server/ai-engine/routes/personalDistillRoutes.ts
import { Router } from 'express';
import type { PersonalDistillController } from '../controllers/PersonalDistillController';

/**
 * 个人经验蒸馏路由（Feature 2）。
 * 落点固定为「个人知识库」KB，不绑定 path 上的 kbId，因此无需 kbWritableMiddleware。
 * 三者均为写/读混合操作，但鉴权由全局中间件统一处理。
 */
export function buildPersonalDistillRouter(controller: PersonalDistillController): Router {
  const router = Router();

  router.post('/personal-distill/scan', controller.scanHandler);
  router.post('/personal-distill/distill', controller.distillHandler);
  router.post('/personal-distill/import', controller.importHandler);

  return router;
}
