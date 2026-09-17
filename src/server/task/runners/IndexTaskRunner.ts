// src/server/task/runners/IndexTaskRunner.ts
import { childLogger } from '../../common/index';
import type { ITaskRunner, TaskResult, TaskRunContext } from './ITaskRunner';
import type { DocumentRepository } from '../../kb-doc/repositories/DocumentRepository';
import type { ChunkService } from '../../ai-engine/services/ChunkService';
import type { EmbeddingService } from '../../ai-engine/services/EmbeddingService';

const log = childLogger('task:IndexTaskRunner');

/**
 * 索引任务执行器。对 docIds 逐个：分块 → 向量化 → 写入 vec_chunks。
 * 幂等：已索引（status=indexed 且非 forceReindex）文档可跳过。
 */
export class IndexTaskRunner implements ITaskRunner {
  public readonly type = 'index';
  public readonly version = 1;
  public readonly canResume = true;

  public constructor(
    private readonly docRepo: DocumentRepository,
    private readonly chunkService: ChunkService,
    private readonly embeddingService: EmbeddingService,
    private readonly getParsedText: (docId: string) => Promise<string | null>,
  ) {}

  public async run(ctx: TaskRunContext): Promise<TaskResult> {
    const payload = ctx.payload as { kind: 'index'; docIds?: string[]; forceReindex?: boolean };
    const docIds = payload.docIds ?? [];
    let succeeded = 0;
    let skipped = 0;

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
        const doc = await this.docRepo.findById(docId);
        if (!doc || doc.docType === 'dir') {
          skipped++;
          continue;
        }
        if (!payload.forceReindex && doc.status === 'indexed') {
          // 检查是否已有分块，避免重复索引
          const count = await this.chunkService.getChunksByDoc(docId);
          if (count.length > 0) {
            succeeded++;
            continue;
          }
        }
        const text = await this.getParsedText(docId);
        if (!text || text.trim().length === 0) {
          skipped++;
          continue;
        }
        const chunks = await this.chunkService.chunkDocument(
          ctx.kbId,
          docId,
          text,
        );
        await this.embeddingService.embedChunks(ctx.kbId, chunks);
        succeeded++;
        doneSet.add(docId);
      } catch (err) {
        skipped++;
        log.warn({ err, docId }, '索引文档失败（记录后继续）');
      }
    }

    return {
      succeeded,
      skipped,
      durationMs: 0,
      checkpointPath: 'auto',
    };
  }
}
