// src/server/task/repositories/TaskRepository.ts
import { Op, type FindOptions } from 'sequelize';
import { BaseRepository } from '../../common/index';
import { Task } from '../models/Task';
import type { TaskStatus } from '../types';
import { TERMINAL_STATUSES, UNFINISHED_STATUSES } from '../types';

export class TaskRepository extends BaseRepository<Task> {
  public constructor() {
    super(Task);
  }

  public async findByKbId(kbId: string, options?: FindOptions): Promise<Task[]> {
    return this.model.findAll({
      where: { kbId } as never,
      order: [['created_at', 'ASC']],
      ...options,
    });
  }

  public async findActiveByKbId(kbId: string): Promise<Task[]> {
    return this.model.findAll({
      where: {
        kbId,
        status: { [Op.in]: [...UNFINISHED_STATUSES] },
      } as never,
      order: [['priority', 'DESC'], ['created_at', 'ASC']],
    });
  }

  public async countActiveByKbId(kbId: string): Promise<number> {
    return this.model.count({
      where: {
        kbId,
        status: { [Op.in]: [...UNFINISHED_STATUSES] },
      } as never,
    });
  }

  public async findOldestPending(): Promise<Task | null> {
    return this.model.findOne({
      where: { status: 'pending' } as never,
      order: [['priority', 'DESC'], ['created_at', 'ASC']],
    });
  }

  public async markRunning(taskId: string, workerId: string): Promise<void> {
    await this.model.update(
      {
        status: 'running',
        workerId,
        startedAt: new Date(),
      } as never,
      { where: { id: taskId } as never },
    );
  }

  public async markCompleted(
    taskId: string,
    succeeded: number,
    skipped: number,
    durationMs: number,
  ): Promise<void> {
    await this.model.update(
      {
        status: 'completed',
        progressPct: 100,
        finishedAt: new Date(),
      } as never,
      { where: { id: taskId } as never },
    );
  }

  public async markFailed(
    taskId: string,
    errorCode: string,
    errorMessage: string,
  ): Promise<void> {
    await this.model.update(
      {
        status: 'failed',
        errorCode,
        errorMessage,
        finishedAt: new Date(),
      } as never,
      { where: { id: taskId } as never },
    );
  }

  public async markCancelled(taskId: string): Promise<void> {
    await this.model.update(
      {
        status: 'cancelled',
        finishedAt: new Date(),
      } as never,
      { where: { id: taskId } as never },
    );
  }

  public async markPaused(taskId: string, checkpointPath: string): Promise<void> {
    await this.model.update(
      {
        status: 'paused',
        checkpointPath,
      } as never,
      { where: { id: taskId } as never },
    );
  }

  public async updateProgress(
    taskId: string,
    processed: number,
    total: number,
    progressPct: number,
    currentItem: string | null,
  ): Promise<void> {
    await this.model.update(
      {
        processed,
        total,
        progressPct,
        currentItem,
      } as never,
      { where: { id: taskId } as never },
    );
  }

  public async findRunningByWorker(workerId: string): Promise<Task | null> {
    return this.model.findOne({
      where: {
        workerId,
        status: 'running',
      } as never,
    });
  }

  public async deleteCompleted(olderThanMs: number): Promise<number> {
    const cutoff = new Date(Date.now() - olderThanMs);
    return this.model.destroy({
      where: {
        status: { [Op.in]: [...TERMINAL_STATUSES] },
        finishedAt: { [Op.lt]: cutoff },
      } as never,
    });
  }
}
