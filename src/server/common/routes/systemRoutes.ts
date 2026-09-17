// src/server/common/routes/systemRoutes.ts
import { Router } from 'express';
import { validateMiddleware } from '../middleware/validateMiddleware';
import { updateSettingsRequestSchema } from '../dto/requests';
import type { SystemController } from '../controllers/SystemController';

/** /internal/* 路由：豁免 originGuard / localToken / rateLimit（挂载隔离，非 if 跳过） */
export function buildInternalRouter(controller: SystemController, localToken: string): Router {
  const router = Router();
  router.get('/health', controller.healthHandler);
  // 返回 LocalToken 供前端自动注入请求头（仅限 localhost 调用）
  router.get('/bootstrap', (_req, res) => {
    res.json({ token: localToken });
  });
  // Ollama 嵌入模型状态（供前端启动动画判断）
  router.get('/ollama-status', controller.ollamaStatusHandler);
  return router;
}

/** /api/v1/system/* 路由 */
export function buildSystemRouter(controller: SystemController): Router {
  const router = Router();
  router.get('/disk', controller.diskHandler);
  router.get('/settings', controller.getSettingsHandler);
  router.put(
    '/settings',
    validateMiddleware(updateSettingsRequestSchema, 'body'),
    controller.updateSettingsHandler,
  );
  return router;
}
