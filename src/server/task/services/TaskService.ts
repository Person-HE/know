// src/server/task/services/TaskService.ts
import {
  BusinessError,
  ERROR_CODES,
  childLogger,
  eventBus,
  type EventBus,
  CHECKPOINT_FORMAT_VERSION,
  buildPaginated,
  type Paginated,
  type PaginationQuery,
} from '../../common/index';
import { Op } from 'sequelize';
import type { TaskRepository } from '../repositories/TaskRepository';
import type { TaskScheduler } from './TaskScheduler';
import type { CheckpointService } from './CheckpointService';
import type { ProgressReporter } from './ProgressReporter';
import type { Task } from '../models/Task';
import type { TaskType, TaskStatus, TaskPayload } from '../types';
import { TASK_TYPES, TERMINAL_STATUSES, UNFINISHED_STATUSES } from '../types';
import { TASK_PRIORITY_MIN, TASK_PRIORITY_MAX, TASK_WRITE_MATRIX } from '../constants/task';
import { toTaskDto, type TaskDto } from '../dto/TaskDto';
import { TaskRunnerRegistry } from '../runners/TaskRunnerRegistry';
import type { ITaskRunner, TaskRunContext } from '../runners/ITaskRunner';

const log = childLogger('TaskService');

export interface CreateTaskInput {
  type: TaskType;
  kbId: string;
  payload: TaskPayload;
  priority?: number;
}

export interface ListTasksQuery extends PaginationQuery {
  kbId?: string;
  type?: TaskType;
  status?: TaskStatus;
}

export interface TaskProgressResult {
  taskId: string;
  status: TaskStatus;
  progressPct: number;
  processed: number;
  total: number;
  currentItem: string | null;
}

export class TaskService {
  /** taskId → shouldPause 信号标志 */
  private readonly pauseSignals = new Map<string, boolean>();
  /** Injected after construction via setScheduler (breaks TaskService↔TaskScheduler cycle). */
  private scheduler: TaskScheduler | null = null;

  public constructor(
    private readonly taskRepo: TaskRepository,
    private readonly checkpointService: CheckpointService,
    private readonly progressReporter: ProgressReporter,
    private readonly bus: EventBus = eventBus,
    private readonly runnerRegistry: TaskRunnerRegistry = new TaskRunnerRegistry(),
  ) {}

  /**
   * Wire the scheduler after both sides exist.
   * TaskScheduler depends on TaskService; TaskService only needs enqueue().
   */
  public setScheduler(scheduler: TaskScheduler): void {
    this.scheduler = scheduler;
  }

  public registerRunner(runner: ITaskRunner): void {
    this.runnerRegistry.register(runner);
  }

  public async createTask(input: CreateTaskInput): Promise<TaskDto> {
    if (!TASK_TYPES.includes(input.type)) {
      throw new BusinessError(ERROR_CODES.TSP004, { type: input.type });
    }

    const priority = input.priority ?? 5;
    if (priority < TASK_PRIORITY_MIN || priority > TASK_PRIORITY_MAX) {
      throw new BusinessError(ERROR_CODES.TSP006, { priority });
    }

    if (TASK_WRITE_MATRIX.has(input.type)) {
      const active = await this.taskRepo.countActiveByKbId(input.kbId);
      if (active > 0) {
        // 不严格拒绝，排队等待
      }
    }

    const task = await this.taskRepo.create({
      type: input.type,
      kbId: input.kbId,
      payload: input.payload as any,
      priority,
      status: 'pending',
      progressPct: 0,
      processed: 0,
      total: -1,
    } as never);

    this.scheduler?.enqueue(task.id);
    return toTaskDto(task);
  }

  public async getByIdOrThrow(taskId: string): Promise<Task> {
    const task = await this.taskRepo.findById(taskId);
    if (!task) {
      throw new BusinessError(ERROR_CODES.TSB404, { taskId });
    }
    return task;
  }

  public async listTasks(query: ListTasksQuery): Promise<Paginated<TaskDto>> {
    const where: Record<string, unknown> = {};
    if (query.kbId) where.kbId = query.kbId;
    if (query.type) where.type = query.type;
    if (query.status) where.status = query.status;

    const { rows, count } = await (this.taskRepo as any).model.findAndCountAll({
      where,
      order: [['priority', 'DESC'], ['created_at', 'DESC']],
      offset: (query.page - 1) * query.pageSize,
      limit: query.pageSize,
    });

    return buildPaginated(
      rows.map((t: Task) => toTaskDto(t)),
      count,
      { page: query.page, pageSize: query.pageSize },
    );
  }

  public async getProgress(taskId: string): Promise<TaskProgressResult> {
    const task = await this.getByIdOrThrow(taskId);
    return {
      taskId: task.id,
      status: task.status,
      progressPct: task.progressPct,
      processed: task.processed,
      total: task.total,
      currentItem: task.currentItem,
    };
  }

  public async pauseTask(taskId: string): Promise<TaskDto> {
    const task = await this.getByIdOrThrow(taskId);
    if (task.status !== 'running') {
      throw new BusinessError(ERROR_CODES.TSB003, { taskId, status: task.status });
    }

    this.pauseSignals.set(taskId, true);
    this.bus.publish('task.paused', {
      taskId,
      kbId: task.kbId,
      checkpointPath: task.checkpointPath ?? '',
      processed: task.processed,
      occurredAt: new Date().toISOString(),
    });

    return toTaskDto(task);
  }

  public async resumeTask(taskId: string): Promise<TaskDto> {
    const task = await this.getByIdOrThrow(taskId);
    if (task.status !== 'paused') {
      throw new BusinessError(ERROR_CODES.TSB003, { taskId, status: task.status });
    }

    const runner = this.runnerRegistry.resolve(task.type);
    if (!runner.canResume) {
      throw new BusinessError(ERROR_CODES.TSB007, { taskId, type: task.type });
    }

    if (!task.checkpointPath) {
      throw new BusinessError(ERROR_CODES.TSB009, { taskId });
    }

    await this.taskRepo.update({ status: 'pending' } as never, { where: { id: taskId } as never });
    this.bus.publish('task.resumed', {
      taskId,
      kbId: task.kbId,
      taskType: task.type,
      resumedFrom: task.processed,
      occurredAt: new Date().toISOString(),
    });

    return toTaskDto(task);
  }

  public async cancelTask(taskId: string): Promise<TaskDto> {
    const task = await this.getByIdOrThrow(taskId);
    if (TERMINAL_STATUSES.includes(task.status)) {
      throw new BusinessError(ERROR_CODES.TSB008, { taskId, status: task.status });
    }

    this.pauseSignals.delete(taskId);
    await this.taskRepo.markCancelled(taskId);
    this.progressReporter.cancel(taskId);

    const updated = await this.getByIdOrThrow(taskId);
    return toTaskDto(updated);
  }

  public async markCompleted(
    taskId: string,
    result: { succeeded: number; skipped: number; durationMs: number },
  ): Promise<void> {
    const task = await this.getByIdOrThrow(taskId);
    await this.taskRepo.markCompleted(taskId, result.succeeded, result.skipped, result.durationMs);
    this.progressReporter.cancel(taskId);

    this.bus.publish('task.completed', {
      taskId,
      kbId: task.kbId,
      taskType: task.type,
      succeeded: result.succeeded,
      skipped: result.skipped,
      durationMs: result.durationMs,
      occurredAt: new Date().toISOString(),
    });
  }

  public async markFailed(taskId: string, errorCode: string, errorMessage: string): Promise<void> {
    const task = await this.getByIdOrThrow(taskId);
    await this.taskRepo.markFailed(taskId, errorCode, errorMessage);
    this.progressReporter.cancel(taskId);

    this.bus.publish('task.failed', {
      taskId,
      kbId: task.kbId,
      taskType: task.type,
      errorCode,
      userMessage: errorMessage,
      occurredAt: new Date().toISOString(),
    });
  }

  public async findUnfinishedTasks(kbId?: string): Promise<Task[]> {
    const where: Record<string, unknown> = {
      status: { [Op.in]: [...UNFINISHED_STATUSES] },
    };
    if (kbId) where.kbId = kbId;

    return (this.taskRepo as any).model.findAll({
      where,
      order: [['priority', 'DESC'], ['created_at', 'ASC']],
    });
  }

  /** 标记运行中（内部调用） */
  public async markRunning(taskId: string, workerId: string): Promise<void> {
    await this.taskRepo.markRunning(taskId, workerId);
  }

  /** 检查是否被请求暂停 */
  public shouldPause(taskId: string): boolean {
    return this.pauseSignals.get(taskId) === true;
  }

  /** 清除暂停信号 */
  public clearPauseSignal(taskId: string): void {
    this.pauseSignals.delete(taskId);
  }

  /** 执行单个任务（由 scheduler 调用） */
  public async executeTask(taskId: string, _workerId: string): Promise<void> {
    const task = await this.getByIdOrThrow(taskId);
    const startTime = Date.now();

    const runner = this.runnerRegistry.resolve(task.type);

    const getCheckpoint = (): unknown | undefined => {
      if (task.checkpointPath) {
        return this.checkpointService.load(taskId);
      }
      return undefined;
    };

    const ctx: TaskRunContext = {
      taskId,
      kbId: task.kbId,
      payload: task.payload as any,
      reportProgress: (processed: number, total: number, currentItem?: string) => {
        this.progressReporter.report(taskId, processed, total, currentItem ?? null);
      },
      shouldPause: () => this.shouldPause(taskId),
      getCheckpoint,
    };

    try {
      const result = await runner.run(ctx);
      const durationMs = Date.now() - startTime;

      this.clearPauseSignal(taskId);
      this.progressReporter.flush(taskId);

      if (this.shouldPause(taskId)) {
        const checkpointPath = this.checkpointService.save(
          taskId,
          result.checkpointPath ? { resumed: result.checkpointPath } : { processed: result.succeeded },
          CHECKPOINT_FORMAT_VERSION,
        );
        await this.taskRepo.markPaused(taskId, checkpointPath);
        this.bus.publish('task.paused', {
          taskId,
          kbId: task.kbId,
          checkpointPath,
          processed: result.succeeded,
          occurredAt: new Date().toISOString(),
        });
        return;
      }

      await this.markCompleted(taskId, {
        succeeded: result.succeeded,
        skipped: result.skipped,
        durationMs: result.durationMs ?? durationMs,
      });
    } catch (err) {
      this.clearPauseSignal(taskId);
      this.progressReporter.cancel(taskId);
      throw err;
    }
  }
}
