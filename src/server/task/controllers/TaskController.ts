// src/server/task/controllers/TaskController.ts
import type { NextFunction, Request, Response } from 'express';
import { ok } from '../../common/index';
import type { TaskService } from '../services/TaskService';
import type { ListTasksRequest } from '../dto/requests';
import type { TaskType, TaskStatus } from '../types';
import { toTaskDto, type PauseResultDto, type ResumeResultDto, type CancelResultDto } from '../dto/TaskDto';

export class TaskController {
  public constructor(private readonly taskService: TaskService) {}

  public listTasksHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = req.query as unknown as ListTasksRequest;
      const result = await this.taskService.listTasks({
        page: query.page,
        pageSize: query.pageSize,
        kbId: query.kbId,
        type: query.type as TaskType | undefined,
        status: query.status as TaskStatus | undefined,
      });
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public getTaskHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { taskId } = req.params;
      const task = await this.taskService.getByIdOrThrow(taskId);
      res.status(200).json(ok(toTaskDto(task), req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public getProgressHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { taskId } = req.params;
      const progress = await this.taskService.getProgress(taskId);
      res.status(200).json(ok(progress, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public pauseTaskHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { taskId } = req.params;
      const task = await this.taskService.pauseTask(taskId);
      const dto: PauseResultDto = {
        taskId: task.id,
        status: task.status,
        message: '暂停请求已提交',
      };
      res.status(200).json(ok(dto, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public resumeTaskHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { taskId } = req.params;
      const task = await this.taskService.resumeTask(taskId);
      const dto: ResumeResultDto = {
        taskId: task.id,
        status: task.status,
        message: '任务已恢复',
      };
      res.status(200).json(ok(dto, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public cancelTaskHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { taskId } = req.params;
      const task = await this.taskService.cancelTask(taskId);
      const dto: CancelResultDto = {
        taskId: task.id,
        status: task.status,
        message: '任务已取消',
      };
      res.status(200).json(ok(dto, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };
}
