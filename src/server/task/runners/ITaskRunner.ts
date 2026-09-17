// src/server/task/runners/ITaskRunner.ts
import type { TaskPayload } from '../types';

export interface TaskRunContext {
  taskId: string;
  kbId: string;
  payload: TaskPayload;
  reportProgress: (processed: number, total: number, currentItem?: string) => void;
  shouldPause: () => boolean;
  getCheckpoint: () => unknown | undefined;
}

export interface TaskResult {
  succeeded: number;
  skipped: number;
  durationMs: number;
  checkpointPath?: string;
}

export interface ITaskRunner {
  readonly type: string;
  readonly version: number;
  readonly canResume: boolean;
  run(ctx: TaskRunContext): Promise<TaskResult>;
  serializeCheckpoint?(data: unknown): unknown;
  deserializeCheckpoint?(data: unknown): unknown;
}
