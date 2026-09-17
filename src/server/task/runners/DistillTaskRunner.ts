// src/server/task/runners/DistillTaskRunner.ts
import { childLogger } from '../../common/index';
import type { ITaskRunner, TaskResult, TaskRunContext } from './ITaskRunner';
import type { DistillService } from '../../ai-engine/services/DistillService';

const log = childLogger('task:DistillTaskRunner');

/**
 * 文档蒸馏任务执行器。支撑 distill_file 与 distill_folder 两种任务类型。
 * 同一 runner 以不同 type 实例注册（typeA='distill_file', typeB='distill_folder'）。
 */
export class DistillTaskRunner implements ITaskRunner {
  public readonly version = 1;
  public readonly canResume = true;

  public constructor(
    public readonly type: 'distill_file' | 'distill_folder',
    private readonly distillService: DistillService,
  ) {}

  public async run(ctx: TaskRunContext): Promise<TaskResult> {
    const payload = ctx.payload as
      | { kind: 'distill_file'; docId: string; maxChars?: number }
      | { kind: 'distill_folder'; folderRelPath: string; docIds?: string[]; maxChars?: number };

    if (payload.kind === 'distill_file') {
      const done = ctx.getCheckpoint() as { done?: boolean };
      if (done?.done) {
        return { succeeded: 1, skipped: 0, durationMs: 0 };
      }
      await this.distillService.distillDocument(ctx.kbId, payload.docId, {
        maxChars: payload.maxChars,
      });
      return { succeeded: 1, skipped: 0, durationMs: 0, checkpointPath: 'auto' };
    }

    // distill_folder
    const docIds = payload.docIds ?? [];
    let succeeded = 0;
    let failed = 0;
    const doneSet = new Set<string>();
    const existing = ctx.getCheckpoint() as { done?: string[] } | undefined;
    existing?.done?.forEach((d) => doneSet.add(d));

    for (let i = 0; i < docIds.length; i++) {
      if (ctx.shouldPause()) break;
      const docId = docIds[i];
      ctx.reportProgress(i, docIds.length, docId);
      if (doneSet.has(docId)) {
        succeeded++;
        continue;
      }
      try {
        await this.distillService.distillDocument(ctx.kbId, docId, {
          maxChars: payload.maxChars,
        });
        succeeded++;
        doneSet.add(docId);
      } catch (err) {
        failed++;
        log.warn({ err, docId }, '蒸馏文档失败');
      }
    }

    return {
      succeeded,
      skipped: failed,
      durationMs: 0,
      checkpointPath: 'auto',
    };
  }
}
