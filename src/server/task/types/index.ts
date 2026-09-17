// src/server/task/types/index.ts
export type TaskType = 'import' | 'parse' | 'distill_file' | 'distill_folder' | 'graph' | 'index';
export type TaskStatus = 'pending' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';

export const TASK_TYPES: readonly TaskType[] = ['import', 'parse', 'distill_file', 'distill_folder', 'graph', 'index'] as const;
export const TASK_STATUSES: readonly TaskStatus[] = ['pending', 'running', 'paused', 'completed', 'failed', 'cancelled'] as const;
export const TERMINAL_STATUSES: readonly TaskStatus[] = ['completed', 'failed', 'cancelled'] as const;
export const UNFINISHED_STATUSES: readonly TaskStatus[] = ['pending', 'running', 'paused'] as const;

export type TaskPayload =
  | { kind: 'import'; kbId: string; sourcePath: string; options?: Record<string, unknown> }
  | { kind: 'parse'; kbId: string; docIds: string[] }
  | { kind: 'distill_file'; kbId: string; docId: string; maxChars?: number }
  | { kind: 'distill_folder'; kbId: string; folderRelPath: string; maxChars?: number; recursive?: boolean }
  | { kind: 'graph'; kbId: string; fullRebuild: boolean; topM: number; simThreshold: number; minConfidence: number }
  | { kind: 'index'; kbId: string; docIds?: string[]; forceReindex?: boolean };
