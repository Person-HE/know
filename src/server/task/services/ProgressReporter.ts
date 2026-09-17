// src/server/task/services/ProgressReporter.ts
import { eventBus, type EventBus } from '../../common/index';
import type { TaskRepository } from '../repositories/TaskRepository';

/** 进度上报器：节流 + 落库 + 事件发布 */
export class ProgressReporter {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly dirty = new Map<string, { processed: number; total: number; currentItem: string | null }>();

  public constructor(
    private readonly taskRepo: TaskRepository,
    private readonly bus: EventBus = eventBus,
    private readonly throttleMs = 1000,
  ) {}

  /**
   * 上报进度。leading + trailing 1000ms 节流：
   * - 首次调用立即写 DB + 发事件；
   * - 后续 1s 内的调用仅缓存最新值；
   * - 1s 结束时 trailing flush 缓存值。
   */
  public report(
    taskId: string,
    processed: number,
    total: number,
    currentItem: string | null,
  ): void {
    this.dirty.set(taskId, { processed, total, currentItem });

    if (this.timers.has(taskId)) {
      return;
    }

    // leading: 立即 flush
    this.flush(taskId);

    // trailing: 延迟再次 flush
    const timer = setTimeout(() => {
      this.timers.delete(taskId);
      const pending = this.dirty.get(taskId);
      if (pending) {
        this.flush(taskId);
      }
    }, this.throttleMs);
    this.timers.set(taskId, timer);
  }

  /** 立即刷新缓存的进度到 DB + EventBus */
  public flush(taskId: string): void {
    const data = this.dirty.get(taskId);
    if (!data) return;

    const { processed, total, currentItem } = data;
    const progressPct = total > 0 ? Math.min(100, Math.floor((processed / total) * 100)) : 0;

    // 异步写 DB，不阻塞
    this.taskRepo
      .updateProgress(taskId, processed, total, progressPct, currentItem)
      .catch(() => {
        // 进度写入失败不中断任务
      });

    // 读取 task 以获取 kbId 和 type（从内存 dirty 补充）
    this.taskRepo.findById(taskId).then((task) => {
      if (!task) return;
      this.bus.publish('task.progress', {
        taskId,
        kbId: task.kbId,
        taskType: task.type,
        processed,
        total,
        progress: progressPct,
        currentItem: currentItem ?? '',
        occurredAt: new Date().toISOString(),
      });
    }).catch(() => {
      // 事件发布失败不中断任务
    });

    this.dirty.delete(taskId);
  }

  /** 清理指定任务的定时器 */
  public cancel(taskId: string): void {
    const timer = this.timers.get(taskId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(taskId);
    }
    this.dirty.delete(taskId);
  }
}
