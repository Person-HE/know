// src/server/draft-profile/routes/cognitionRoutes.ts
import { Router } from 'express';
import { validateMiddleware } from '../../common/index';
import {
  captureSchema,
  clusterSchema,
  cognitionDecisionSchema,
  createCognitionSchema,
  draftCognitionSchema,
  listCognitionsSchema,
  refineSchema,
  rejectCognitionSchema,
} from '../dto/requests';
import type { CognitionController } from '../controllers/CognitionController';
import type { CaptureController } from '../controllers/CaptureController';

export function buildCognitionRouter(
  cognitionController: CognitionController,
  captureController: CaptureController,
): Router {
  const router = Router();

  router.post('/cognitions', validateMiddleware(createCognitionSchema, 'body'), cognitionController.createHandler);
  router.get('/cognitions', validateMiddleware(listCognitionsSchema, 'query'), cognitionController.listHandler);
  router.delete('/cognitions/:cogId', cognitionController.deleteHandler);

  // ── 个人认知沉淀（M9）：线索唤醒 / 追问 / 提炼 / 确认 / 拒绝 / 缺口聚类 ──
  router.post('/cognitions/capture', validateMiddleware(captureSchema, 'body'), captureController.captureHandler);
  router.post('/cognitions/refine', validateMiddleware(refineSchema, 'body'), captureController.refineHandler);
  router.post('/cognitions/draft/:cogId', validateMiddleware(draftCognitionSchema, 'body'), captureController.draftHandler);
  router.post('/cognitions/draft/:cogId/confirm', validateMiddleware(cognitionDecisionSchema, 'body'), captureController.confirmHandler);
  router.post('/cognitions/draft/:cogId/reject', validateMiddleware(rejectCognitionSchema, 'body'), captureController.rejectHandler);
  router.post('/cognitions/cluster', validateMiddleware(clusterSchema, 'body'), captureController.clusterHandler);

  return router;
}