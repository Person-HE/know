// src/server/task/constants/task.ts
import { TASK_TYPES, type TaskType } from '../types';
import {
  TASK_PRIORITY_MIN,
  TASK_PRIORITY_MAX,
  CHECKPOINT_FORMAT_VERSION,
} from '../../common/index';

export { TASK_PRIORITY_MIN, TASK_PRIORITY_MAX, CHECKPOINT_FORMAT_VERSION } from '../../common/index';

/** 哪些任务类型是写任务（需要 KB 写锁） */
export const TASK_WRITE_MATRIX: ReadonlySet<TaskType> = new Set<TaskType>([
  'import',
  'distill_file',
  'distill_folder',
  'graph',
  'index',
]);
