// src/server/ai-engine/routes/aiEngineRoutes.ts
import { Router } from 'express';
import {
  kbWritableMiddleware,
  validateMiddleware,
} from '../../common/index';
import {
  askSchema,
  distillSchema,
  reindexSchema,
} from '../dto/requests';
import type { AiEngineController } from '../controllers/AiEngineController';

/**
 * /api/v1 路由装配（ai-engine 部分）。
 * 写路由一律先过 kbWritableMiddleware，再过 zod 校验。
 */
export function buildAiEngineRouter(controller: AiEngineController): Router {
  const router = Router();
  const kbWritable = kbWritableMiddleware({ source: 'params', field: 'kbId' });

  // 蒸馏（写操作）
  router.post(
    '/knowledge-bases/:kbId/distill',
    kbWritable,
    validateMiddleware(distillSchema, 'body'),
    controller.distillationsHandler,
  );

  // 重新索引（写操作）：应用新的 embedding 配置，重新分块 + 向量化
  router.post(
    '/knowledge-bases/:kbId/reindex',
    kbWritable,
    validateMiddleware(reindexSchema, 'body'),
    controller.reindexHandler,
  );

  // RAG 问答（读操作，不需 kbWritable）
  router.post(
    '/knowledge-bases/:kbId/ask',
    validateMiddleware(askSchema, 'body'),
    controller.askHandler,
  );

  // 成本估算（无 kbId，全局路由）
  router.post(
    '/ai/cost-estimate',
    controller.costEstimateHandler,
  );

  // 聊天会话管理（写操作）— 新建会话无需 body 校验，controller 内部处理
  router.post(
    '/knowledge-bases/:kbId/chat/sessions',
    kbWritable,
    controller.chatSessionHandler,
  );

  // 聊天历史（读操作）
  router.get(
    '/knowledge-bases/:kbId/chat/sessions/:sessionId/messages',
    controller.getHistoryHandler,
  );

  // 会话列表（读操作，无需 kbWritable）
  router.get(
    '/knowledge-bases/:kbId/chat/sessions',
    controller.listSessionsHandler,
  );

  return router;
}
