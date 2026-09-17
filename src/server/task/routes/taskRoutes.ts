// src/server/task/routes/taskRoutes.ts
import { Router } from 'express';
import { validateMiddleware } from '../../common/index';
import { listTasksSchema, taskIdParamSchema } from '../dto/requests';
import type { TaskController } from '../controllers/TaskController';

/**
 * /api/v1/tasks* 路由装配。
 * 进度路由（/progress/:taskId）须在 /:taskId 之前声明，避免被后者吞掉。
 */
export function buildTaskRouter(controller: TaskController): Router {
  const router = Router();

  // 列表（最前）
  router.get('/tasks', validateMiddleware(listTasksSchema, 'query'), controller.listTasksHandler);

  // 进度（在 :taskId 路由之前，避免 param 冲突）
  router.get('/tasks/progress/:taskId', validateMiddleware(taskIdParamSchema, 'params'), controller.getProgressHandler);

  // 详情
  router.get('/tasks/:taskId', validateMiddleware(taskIdParamSchema, 'params'), controller.getTaskHandler);

  // 操作
  router.post('/tasks/:taskId/pause', validateMiddleware(taskIdParamSchema, 'params'), controller.pauseTaskHandler);
  router.post('/tasks/:taskId/resume', validateMiddleware(taskIdParamSchema, 'params'), controller.resumeTaskHandler);
  router.post('/tasks/:taskId/cancel', validateMiddleware(taskIdParamSchema, 'params'), controller.cancelTaskHandler);

  return router;
}
