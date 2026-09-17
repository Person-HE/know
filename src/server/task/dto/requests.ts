// src/server/task/dto/requests.ts
import { z } from 'zod';
import { TASK_TYPES, TASK_STATUSES } from '../types';
import { TASK_PRIORITY_MIN, TASK_PRIORITY_MAX } from '../constants/task';

/** POST /api/v1/tasks */
export const createTaskSchema = z
  .object({
    type: z.enum(TASK_TYPES as unknown as [string, ...string[]]),
    kbId: z.string().min(1, '知识库 ID 不能为空'),
    payload: z.record(z.unknown()),
    priority: z.number().int().min(TASK_PRIORITY_MIN).max(TASK_PRIORITY_MAX).default(5),
  })
  .strict();
export type CreateTaskRequest = z.infer<typeof createTaskSchema>;

/** GET /api/v1/tasks/:taskId */
export const taskIdParamSchema = z
  .object({
    taskId: z.string().uuid('任务 ID 必须为合法 UUID'),
  })
  .strict();
export type TaskIdParam = z.infer<typeof taskIdParamSchema>;

/** GET /api/v1/tasks */
export const listTasksSchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(200).default(20),
    kbId: z.string().optional(),
    type: z.enum(TASK_TYPES as unknown as [string, ...string[]]).optional(),
    status: z.enum(TASK_STATUSES as unknown as [string, ...string[]]).optional(),
  })
  .strict();
export type ListTasksRequest = z.infer<typeof listTasksSchema>;
