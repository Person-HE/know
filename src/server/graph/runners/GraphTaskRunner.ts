// src/server/graph/runners/GraphTaskRunner.ts
import crypto from 'node:crypto';
import {
  ERROR_CODES,
  ExternalFailureError,
  BusinessError,
  childLogger,
  CHECKPOINT_FORMAT_VERSION,
} from '../../common/index';
import type { RelationExtractService } from '../services/RelationExtractService';
import type { GraphEdgeRepository } from '../repositories/GraphEdgeRepository';
import type { EventBus } from '../../common/events/EventBus';
import type { Document } from '../../kb-doc/models/Document';
import type { ITaskRunner, TaskResult, TaskRunContext } from '../../task/runners/ITaskRunner';

const log = childLogger('graph:runner');

/**
 * 图谱任务执行器。符合 task 模块 ITaskRunner 契约（reportProgress/shouldPause/getCheckpoint）。
 */
export class GraphTaskRunner implements ITaskRunner {
  public readonly type = 'graph';
  public readonly version = 1;
  public readonly canResume = true;

  public constructor(
    private readonly extractService: RelationExtractService,
    private readonly edgeRepo: GraphEdgeRepository,
    private readonly docService: {
      listByKb(kbId: number, opts: unknown): Promise<{ items: unknown[]; total: number }>;
    },
    private readonly retrievalService: {
      findSimilar(docId: string, topK: number): Promise<Array<{ docId: string; score: number }>>;
    },
    private readonly bus: EventBus,
  ) {}

  public async run(ctx: TaskRunContext): Promise<TaskResult> {
    const { taskId, kbId } = ctx;
    const payload = ctx.payload as {
      kind: 'graph';
      kbId: string;
      fullRebuild: boolean;
      topM: number;
      simThreshold: number;
      minConfidence: number;
    };
    const kbIdNum = Number(kbId);
    let edgesAdded = 0;

    log.info({ taskId, kbId, fullRebuild: payload.fullRebuild }, '图谱任务开始');

    if (payload.fullRebuild) {
      const deleted = await this.edgeRepo.deleteByKb(kbIdNum);
      log.info({ taskId, deleted }, '全量重建：已清空旧边');
    }

    const docs = await this.loadDocs(kbIdNum);
    if (docs.length < 2) {
      log.info({ taskId, docCount: docs.length }, '文档数不足，跳过图谱生成');
      return { succeeded: 0, skipped: docs.length, durationMs: 0 };
    }

    const plan = await this.extractService.buildCandidatePairs(
      kbIdNum, docs, payload.topM, payload.simThreshold,
    );
    log.info({ taskId, totalPairs: plan.totalPairs, units: plan.units.length }, '候选对构建完成');

    const doneSet = new Set<string>();
    const cp = ctx.getCheckpoint() as { done?: string[] } | undefined;
    if (cp?.done) cp.done.forEach((d) => doneSet.add(d));

    const total = plan.units.length;
    let processed = 0;

    for (const unit of plan.units) {
      if (ctx.shouldPause()) {
        log.info({ taskId, processed, edgesAdded }, '任务暂停，保存检查点');
        break;
      }
      ctx.reportProgress(processed, total, unit.docId);
      if (doneSet.has(unit.docId)) {
        processed++;
        continue;
      }

      const doc = docs.find((d) => d.id === unit.docId);
      if (!doc) {
        processed++;
        continue;
      }

      try {
        const pending = await this.extractService.extractForDocument(
          kbIdNum, doc!, unit, undefined, taskId,
        );
        for (const edge of pending) {
          const exists = await this.edgeRepo.existsByTriplet(
            edge.sourceDocId, edge.targetDocId, edge.relationType as never,
          );
          if (exists) continue;
          try {
            await this.edgeRepo.create({
              id: crypto.randomUUID(),
              kbId: kbIdNum,
              sourceDocId: edge.sourceDocId,
              targetDocId: edge.targetDocId,
              relationType: edge.relationType,
              relationDesc: edge.relationDesc,
              confidence: edge.confidence,
              origin: edge.origin,
              isDirected: 1,
              sourceTaskId: edge.sourceTaskId,
            } as never);
            edgesAdded++;
          } catch (err) {
            log.debug({ err, edge }, '边落库失败（可能重复）');
          }
        }
        doneSet.add(unit.docId);
      } catch (err) {
        log.warn({ err, docId: unit.docId }, '文档关系抽取失败');
      }
      processed++;
    }

    log.info({ taskId, processed, edgesAdded }, '图谱任务完成');
    this.bus.publish('graph.generated', {
      kbId,
      nodeCount: docs.length,
      edgeCount: edgesAdded,
      truncated: false,
      occurredAt: new Date().toISOString(),
    });

    return {
      succeeded: processed,
      skipped: total - processed,
      durationMs: 0,
      checkpointPath: 'auto',
    };
  }

  public serializeCheckpoint(data: unknown): unknown {
    return { version: CHECKPOINT_FORMAT_VERSION, data };
  }

  public deserializeCheckpoint(raw: unknown): unknown {
    const obj = raw as { version?: number; data?: unknown };
    if (obj.version !== CHECKPOINT_FORMAT_VERSION) {
      throw new ExternalFailureError(ERROR_CODES.TSF002, { detail: 'checkpoint version mismatch' });
    }
    return obj.data;
  }

  private async loadDocs(kbId: number): Promise<Document[]> {
    const result = await this.docService.listByKb(kbId, {
      query: {},
      sort: 'filename',
      page: 1,
      pageSize: 10000,
      resolved: false,
    });
    return result.items.map((row: unknown) => {
      const r = row as { row?: Document } | Document;
      return ('row' in r ? r.row : r) as Document;
    }).filter((d) => d.docType === 'file');
  }
}
