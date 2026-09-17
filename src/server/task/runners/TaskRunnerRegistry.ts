// src/server/task/runners/TaskRunnerRegistry.ts
import { BusinessError, ERROR_CODES, ExternalFailureError, logger } from '../../common/index';
import type { ITaskRunner } from './ITaskRunner';

export class TaskRunnerRegistry {
  private readonly runners = new Map<string, ITaskRunner>();

  public register(runner: ITaskRunner): void {
    if (this.runners.has(runner.type)) {
      throw new ExternalFailureError(ERROR_CODES.TSF005, {
        type: runner.type,
        detail: '重复注册',
      });
    }
    this.runners.set(runner.type, runner);
    logger.debug({ type: runner.type, version: runner.version }, 'TaskRunner 注册成功');
  }

  public resolve(type: string): ITaskRunner {
    const runner = this.runners.get(type);
    if (!runner) {
      throw new BusinessError(ERROR_CODES.TSF003, { type });
    }
    return runner;
  }

  public has(type: string): boolean {
    return this.runners.has(type);
  }

  public listRegistered(): string[] {
    return Array.from(this.runners.keys());
  }

  public assertAllRegistered(requiredTypes: string[]): void {
    const missing = requiredTypes.filter((t) => !this.runners.has(t));
    if (missing.length > 0) {
      throw new ExternalFailureError(ERROR_CODES.TSF003, {
        missing,
        detail: `以下任务类型缺少 Runner: ${missing.join(', ')}`,
      });
    }
  }
}
