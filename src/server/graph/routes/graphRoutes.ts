// src/server/graph/routes/graphRoutes.ts
import { Router } from 'express';
import {
  kbWritableMiddleware,
  validateMiddleware,
} from '../../common/index';
import {
  generateGraphSchema,
  updateEdgesSchema,
  exportGraphSchema,
  getGraphDataSchema,
} from '../dto/requests';
import type { GraphController } from '../controllers/GraphController';

/**
 * /api/v1/graph 路由装配。
 * 写路由一律先过 kbWritableMiddleware（只读库隔离），再过 zod 校验。
 */
export function buildGraphRouter(controller: GraphController): Router {
  const router = Router();
  const kbWritable = kbWritableMiddleware({ source: 'params', field: 'kbId' });

  // 触发图谱生成（写操作）
  router.post(
    '/knowledge-bases/:kbId/graph',
    kbWritable,
    validateMiddleware(generateGraphSchema, 'body'),
    controller.generateHandler,
  );

  // 获取图谱数据（只读）
  router.get(
    '/knowledge-bases/:kbId/graph',
    validateMiddleware(getGraphDataSchema, 'query'),
    controller.getGraphDataHandler,
  );

  // 批量更新边（写操作）
  router.patch(
    '/knowledge-bases/:kbId/graph/edges',
    kbWritable,
    validateMiddleware(updateEdgesSchema, 'body'),
    controller.updateEdgesHandler,
  );

  // 删除单条边（写操作）
  router.delete(
    '/knowledge-bases/:kbId/graph/edges/:edgeId',
    kbWritable,
    controller.deleteEdgeHandler,
  );

  // 导出图谱（只读）
  router.get(
    '/knowledge-bases/:kbId/graph/export',
    validateMiddleware(exportGraphSchema, 'query'),
    controller.exportGraphHandler,
  );

  return router;
}
