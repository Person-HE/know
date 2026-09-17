// src/server/task/services/TaskStateMachine.ts
import { BusinessError, ERROR_CODES } from '../../common/index';
import type { TaskStatus } from '../types';
import { TASK_STATUSES } from '../types';

/** 合法的状态转移矩阵 */
const TRANSITIONS: ReadonlyMap<TaskStatus, ReadonlySet<TaskStatus>> = new Map<TaskStatus, ReadonlySet<TaskStatus>>([
  ['pending', new Set<TaskStatus>(['running', 'cancelled'])],
  ['running', new Set<TaskStatus>(['paused', 'completed', 'failed', 'cancelled'])],
  ['paused', new Set<TaskStatus>(['pending', 'cancelled'])],
]);

/** 状态可读标签 */
const STATUS_LABELS: ReadonlyMap<TaskStatus, string> = new Map([
  ['pending', '等待中'],
  ['running', '运行中'],
  ['paused', '已暂停'],
  ['completed', '已完成'],
  ['failed', '已失败'],
  ['cancelled', '已取消'],
]);

export class TaskStateMachine {
  public canTransit(from: TaskStatus, to: TaskStatus): boolean {
    if (!TASK_STATUSES.includes(from) || !TASK_STATUSES.includes(to)) {
      return false;
    }
    const allowed = TRANSITIONS.get(from);
    return allowed !== undefined && allowed.has(to);
  }

  public assertTransit(from: TaskStatus, to: TaskStatus): void {
    if (!this.canTransit(from, to)) {
      throw new BusinessError(ERROR_CODES.TSB003, {
        from,
        to,
        detail: `状态 '${from}' → '${to}' 不允许`,
      });
    }
  }

  public getStatusLabel(status: TaskStatus): string {
    return STATUS_LABELS.get(status) ?? status;
  }
}
