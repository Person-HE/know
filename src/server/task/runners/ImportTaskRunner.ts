// src/server/task/runners/ImportTaskRunner.ts
import { ExternalFailureError, ERROR_CODES, childLogger } from '../../common/index';
import type { ITaskRunner, TaskResult, TaskRunContext } from './ITaskRunner';

const log = childLogger('task:ImportTaskRunner');

/**
 * 导入任务执行器。通过 IImportTaskGateway.createImportTask 传入的 executor 执行实际导入。
 * executor 使用闭包存储（keyed by taskId），运行时取出执行。
 */
export class ImportTaskRunner implements ITaskRunner {
  public readonly type = 'import';
  public readonly version = 1;
  public readonly canResume = false;

  private readonly executors = new Map<string, (taskId: string) => Promise<void>>();

  /** 由 task 模块注册 executor（IImportTaskGateway 实现时调用） */
  public bindExecutor(taskId: string, executor: (taskId: string) => Promise<void>): void {
    this.executors.set(taskId, executor);
  }

  public async run(ctx: TaskRunContext): Promise<TaskResult> {
    const executor = this.executors.get(ctx.taskId);
    if (!executor) {
      throw new ExternalFailureError(ERROR_CODES.TSF004, {
        taskId: ctx.taskId,
        detail: '导入执行器未绑定',
      });
    }
    const start = Date.now();
    log.info({ taskId: ctx.taskId, kbId: ctx.kbId }, '导入任务开始');
    await executor(ctx.taskId);
    this.executors.delete(ctx.taskId);
    log.info({ taskId: ctx.taskId }, '导入任务完成');
    return { succeeded: 0, skipped: 0, durationMs: Date.now() - start };
  }
}
