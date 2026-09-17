// src/server/task/runners/ParseTaskRunner.ts
import { childLogger } from '../../common/index';
import type { ITaskRunner, TaskResult, TaskRunContext } from './ITaskRunner';
import type { ExtractorRegistry } from '../../kb-doc/extractors/ExtractorRegistry';
import type { DocumentRepository } from '../../kb-doc/repositories/DocumentRepository';

const log = childLogger('task:ParseTaskRunner');

type DocServiceLike = {
  parseDocument(
    docId: string,
    extractor: (absPath: string) => Promise<{
      text: string | null;
      pageCount?: number | null;
      durationMs?: number | null;
      width?: number | null;
      height?: number | null;
      metadata?: unknown;
      truncated?: boolean;
    }>,
  ): Promise<{ charCount: number }>;
};

/**
 * 解析任务执行器。对 payload.docIds 逐个调用解析管线（提取器 + status 流转）。
 */
export class ParseTaskRunner implements ITaskRunner {
  public readonly type = 'parse';
  public readonly version = 1;
  public readonly canResume = true;

  public constructor(
    private readonly docService: DocServiceLike,
    private readonly docRepo: DocumentRepository,
    private readonly extractors: ExtractorRegistry,
  ) {}

  public async run(ctx: TaskRunContext): Promise<TaskResult> {
    const payload = ctx.payload as { kind: 'parse'; docIds: string[] };
    const docIds = payload.docIds ?? [];
    const total = docIds.length;

    let succeeded = 0;
    let skipped = 0;

    // 中断收尾：正在解析的文档可能被暂停/取消/异常掐断，错过 parseDocument
    // 的 indexed/failed 落库而永久卡在 'parsing'。记下 in-flight，退出时回滚。
    let inFlightDocId: string | null = null;
    try {
      for (let i = 0; i < total; i++) {
        if (ctx.shouldPause()) {
          log.info({ taskId: ctx.taskId, processed: i }, '解析任务暂停');
          break;
        }
        const docId = docIds[i];
        ctx.reportProgress(i, total, docId);

        // 续传：跳过已解析（status = indexed）文档
        if (ctx.getCheckpoint()) {
          const cp = ctx.getCheckpoint() as { done?: string[] };
          if (cp?.done?.includes(docId)) {
            succeeded++;
            continue;
          }
        }

        const doc = await this.docRepo.findById(docId);
        if (!doc) {
          skipped++;
          continue;
        }
        const extractor = this.extractors.get(doc.ext);
        inFlightDocId = docId;
        try {
          await this.docService.parseDocument(docId, (p) => extractor.extract(p));
          succeeded++;
        } catch (err) {
          log.warn({ err, docId }, '解析文档失败（记录后继续）');
          skipped++;
        } finally {
          inFlightDocId = null;
        }
      }

      return {
        succeeded,
        skipped,
        durationMs: 0,
        checkpointPath: ctx.getCheckpoint() ? 'auto' : undefined,
      };
    } finally {
      // 被暂停/取消/异常退出时，把尚未完成的 in-flight 文档回滚为 pending，
      // 与启动自愈共同保证 'parsing' 永不会永久定格。
      if (inFlightDocId && (await this.docRepo.findById(inFlightDocId))) {
        await this.docRepo.resetParsingStatus(inFlightDocId);
        log.warn({ taskId: ctx.taskId, docId: inFlightDocId }, '中断收尾：回滚解析中文档 → pending');
      }
    }
  }
}
