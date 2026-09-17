// src/server/task/services/TaskScheduler.ts
import { BusinessError, ERROR_CODES, logger, childLogger } from '../../common/index';
import type { TaskRepository } from '../repositories/TaskRepository';
import type { TaskService } from './TaskService';
import type { TaskStatus } from '../types';
import { TASK_WRITE_MATRIX } from '../constants/task';

const log = childLogger('TaskScheduler');

export class TaskScheduler {
  private runningCount = 0;
  private stopping = false;
  private loopPromise: Promise<void> | null = null;
  /** kbId → 写锁持有者 taskId */
  private readonly kbWriteLocks = new Map<string, string>();

  public constructor(
    private readonly taskRepo: TaskRepository,
    private readonly taskService: TaskService,
    private readonly maxConcurrent: number = 2,
  ) {}

  /** 入队：将 pending 任务加入调度 */
  public enqueue(_taskId: string): void {
    // 入队本身不做操作，start 轮询时会从 DB 捞取
  }

  /** 启动调度循环 */
  public start(): void {
    if (this.loopPromise) return;
    this.stopping = false;
    this.loopPromise = this.loop();
    log.info('任务调度器已启动');
  }

  /** 优雅停止：等待当前循环结束后退出 */
  public async stop(): Promise<void> {
    this.stopping = true;
    if (this.loopPromise) {
      await this.loopPromise;
      this.loopPromise = null;
    }
    log.info('任务调度器已停止');
  }

  public getRunningCount(): number {
    return this.runningCount;
  }

  /** 检查并获取 KB 写锁 */
  public acquireKbWriteLock(kbId: string, taskId: string): boolean {
    const existing = this.kbWriteLocks.get(kbId);
    if (existing && existing !== taskId) {
      return false;
    }
    this.kbWriteLocks.set(kbId, taskId);
    return true;
  }

  /** 释放 KB 写锁 */
  public releaseKbWriteLock(kbId: string): void {
    this.kbWriteLocks.delete(kbId);
  }

  private async loop(): Promise<void> {
    while (!this.stopping) {
      try {
        await this.tick();
      } catch (err) {
        log.error({ err }, '调度循环 tick 异常');
      }
      await this.sleep(500);
    }
  }

  private async tick(): Promise<void> {
    if (this.runningCount >= this.maxConcurrent) return;

    const task = await this.taskRepo.findOldestPending();
    if (!task) return;

    // 写锁检查
    const isWrite = TASK_WRITE_MATRIX.has(task.type as any);
    if (isWrite && !this.acquireKbWriteLock(task.kbId, task.id)) {
      log.debug({ taskId: task.id, kbId: task.kbId }, 'KB 写锁冲突，跳过');
      return;
    }

    this.runningCount++;
    this.executeTask(task.id).catch((err) => {
      log.error({ err, taskId: task.id }, '任务执行异常');
    });
  }

  private async executeTask(taskId: string): Promise<void> {
    const workerId = `worker-${process.pid}-${Date.now()}`;
    try {
      await this.taskRepo.markRunning(taskId, workerId);
      await this.taskService.markRunning(taskId, workerId);
      await this.taskService.executeTask(taskId, workerId);
    } catch (err) {
      log.error({ err, taskId }, '任务执行失败');
      const code = (err as any)?.code ?? ERROR_CODES.TSF004;
      const message = (err as any)?.userMessage ?? '任务执行失败';
      await this.taskService.markFailed(taskId, code, message);
    } finally {
      const task = await this.taskRepo.findById(taskId);
      if (task) {
        this.releaseKbWriteLock(task.kbId);
      }
      this.runningCount--;
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
