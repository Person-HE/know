// src/server/task/dto/TaskDto.ts
import type { Task } from '../models/Task';
import type { TaskType, TaskStatus } from '../types';

export interface TaskDto {
  id: string;
  type: TaskType;
  status: TaskStatus;
  kbId: string;
  priority: number;
  progressPct: number;
  processed: number;
  total: number;
  currentItem: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  checkpointPath: string | null;
  workerId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** 任务载荷（import/parse/distill 等场景的展示信息依赖此字段，前端据此渲染任务名） */
  payload: Record<string, unknown>;
}

export interface TaskProgressDto {
  taskId: string;
  status: TaskStatus;
  progressPct: number;
  processed: number;
  total: number;
  currentItem: string | null;
}

export interface PauseResultDto {
  taskId: string;
  status: TaskStatus;
  message: string;
}

export interface ResumeResultDto {
  taskId: string;
  status: TaskStatus;
  message: string;
}

export interface CancelResultDto {
  taskId: string;
  status: TaskStatus;
  message: string;
}

export function toTaskDto(task: Task): TaskDto {
  return {
    id: task.id,
    type: task.type as TaskType,
    status: task.status as TaskStatus,
    kbId: task.kbId,
    priority: task.priority,
    progressPct: task.progressPct,
    processed: task.processed,
    total: task.total,
    currentItem: task.currentItem,
    errorCode: task.errorCode,
    errorMessage: task.errorMessage,
    checkpointPath: task.checkpointPath,
    workerId: task.workerId,
    startedAt: task.startedAt?.toISOString() ?? null,
    finishedAt: task.finishedAt?.toISOString() ?? null,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
    payload: task.payload ?? {},
  };
}
