// src/server/graph/services/GraphService.ts
import crypto from 'node:crypto';
import {
  BusinessError,
  ValidationError,
  ERROR_CODES,
  logger,
  childLogger,
  getSequelize,
  eventBus,
  cacheService,
  type EventBus,
  type CacheService,
} from '../../common/index';
import type { GraphEdgeRepository } from '../repositories/GraphEdgeRepository';
import type { RelationExtractService } from './RelationExtractService';
import type { DocumentService } from '../../kb-doc/services/DocumentService';
import type { KnowledgeBaseService } from '../../kb-doc/services/KnowledgeBaseService';
import type { GraphEdge } from '../models/GraphEdge';
import type { Document } from '../../kb-doc/models/Document';
import {
  RELATION_TYPES,
  RELATION_TYPE_DIRECTED,
  type RelationType,
} from '../models/graphEnums';
import { toGraphNodeDto, type GraphNodeDto } from '../dto/GraphNodeDto';
import { toGraphEdgeDto, type GraphEdgeDto } from '../dto/GraphEdgeDto';
import type { GraphDataDto, GraphMetaDto } from '../dto/GraphDataDto';
import {
  type UpdateEdgesRequest,
  type GenerateGraphRequest,
  type ExportGraphRequest,
  type GetGraphDataRequest,
} from '../dto/requests';
import type {
  GenerateGraphResultDto,
  UpdateEdgesResultDto,
  DeleteEdgeResultDto,
  ExportGraphResultDto,
} from '../dto/results';
import type { EdgeOperation } from '../dto/EdgeOperationDto';
import { GraphSerializer } from './GraphSerializer';

const log = childLogger('graph:service');
const GRAPH_CACHE_TTL_MS = 30_000;
const GRAPH_NODE_LIMIT = 2000;

/** 任务服务接口（依赖倒置） */
export interface ITaskService {
  findActiveByKb(kbId: string, taskType: string): Promise<{ id: string } | null>;
  create(params: {
    kbId: string;
    taskType: string;
    priority: number;
    payload: unknown;
  }): Promise<{ id: string }>;
}

/** Token 估算器接口 */
export interface ITokenEstimator {
  estimate(text: string): number;
}

export class GraphService {
  public constructor(
    private readonly edgeRepo: GraphEdgeRepository,
    private readonly extractService: RelationExtractService,
    private readonly docService: DocumentService,
    private readonly kbService: KnowledgeBaseService,
    private readonly taskService: ITaskService,
    private readonly tokenEstimator: ITokenEstimator,
    private readonly bus: EventBus = eventBus,
    private readonly cache: CacheService = cacheService,
    private readonly sequelize: ReturnType<typeof getSequelize> | null = null,
  ) {}

  /** 触发图谱生成（仅手动；校验 KB + 无活跃 graph 任务 + 估算成本 + 建任务） */
  public async generateGraph(
    kbId: number,
    req: GenerateGraphRequest,
  ): Promise<GenerateGraphResultDto> {
    await this.kbService.assertWritable(kbId);
    const kb = await this.kbService.getByIdOrThrow(kbId);

    const activeTask = await this.taskService.findActiveByKb(String(kbId), 'graph');
    if (activeTask) {
      throw new BusinessError(ERROR_CODES.GRB002, { kbId, existingTaskId: activeTask.id });
    }

    // 估算候选对数（O(n) 粗估）
    const docs = await this.docService.listByKb(kbId, {
      query: {},
      sort: 'filename',
      page: 1,
      pageSize: 10000,
      resolved: false,
    });
    const docCount = docs.total;
    const estimatedPairs = Math.min((docCount * (docCount - 1)) / 2, req.topM * docCount);

    // token 估算
    const avgTokens = 500;
    const estimatedTokens = estimatedPairs * avgTokens * 2;
    log.info({ kbId, docCount, estimatedPairs, estimatedTokens }, '图谱生成估算');

    const task = await this.taskService.create({
      kbId: String(kbId),
      taskType: 'graph',
      priority: 5,
      payload: {
        kind: 'graph',
        kbId: String(kbId),
        fullRebuild: req.fullRebuild,
        topM: req.topM,
        simThreshold: req.simThreshold,
        minConfidence: req.minConfidence,
      },
    });

    return {
      taskId: task.id,
      kbId,
      estimatedPairs,
    };
  }

  /** 获取图谱数据（全部文档 + 边 → 计算度 → 2000 节点降级 → 缓存 30s） */
  public async getGraphData(
    kbId: number,
    query: GetGraphDataRequest,
  ): Promise<GraphDataDto> {
    const cacheKey = `graph:data:${kbId}:${query.minConfidence}`;
    const cached = this.cache.get<GraphDataDto>(cacheKey);
    if (cached) return cached;

    await this.kbService.getByIdOrThrow(kbId);

    const docs = await this.docService.listByKb(kbId, {
      query: {},
      sort: 'filename',
      page: 1,
      pageSize: 10000,
      resolved: false,
    });

    const allEdges = query.minConfidence > 0
      ? await this.edgeRepo.findByKbFiltered(kbId, query.minConfidence)
      : await this.edgeRepo.findByKb(kbId);

    // 计算度（每个节点的边数）
    const degreeMap = new Map<string, number>();
    for (const edge of allEdges) {
      degreeMap.set(edge.sourceDocId, (degreeMap.get(edge.sourceDocId) ?? 0) + 1);
      degreeMap.set(edge.targetDocId, (degreeMap.get(edge.targetDocId) ?? 0) + 1);
    }

    // 按度排序取 top 2000
    const docIdSet = new Set<string>();
    const sortedByDegree = [...degreeMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, GRAPH_NODE_LIMIT);
    for (const [id] of sortedByDegree) {
      docIdSet.add(id);
    }

    // 补充无边但属于该 KB 的文档节点（度=0）
    const docMap = new Map<string, Document>();
    for (const row of docs.items) {
      const d = (row as unknown as { row: Document }).row ?? (row as unknown as Document);
      docMap.set(d.id, d);
    }

    for (const [id] of docMap) {
      if (!docIdSet.has(id) && docIdSet.size < GRAPH_NODE_LIMIT) {
        docIdSet.add(id);
      }
    }

    const nodes: GraphNodeDto[] = [];
    for (const id of docIdSet) {
      const doc = docMap.get(id);
      if (doc) {
        nodes.push(toGraphNodeDto(doc, degreeMap.get(id) ?? 0));
      }
    }

    // 过滤边：两端都在节点集合内
    const filteredEdges = allEdges.filter(
      (e) => docIdSet.has(e.sourceDocId) && docIdSet.has(e.targetDocId),
    );
    const edgeDtos = filteredEdges.map(toGraphEdgeDto);

    const truncated = docMap.size > GRAPH_NODE_LIMIT;
    const meta: GraphMetaDto = {
      truncated,
      totalNodes: docMap.size,
      totalEdges: allEdges.length,
      generatedAt: new Date().toISOString(),
    };

    const result: GraphDataDto = { nodes, edges: edgeDtos, meta };
    this.cache.set(cacheKey, result, GRAPH_CACHE_TTL_MS);
    return result;
  }

  /** 批量增删改边（事务性） */
  public async updateEdges(
    kbId: number,
    req: UpdateEdgesRequest,
  ): Promise<UpdateEdgesResultDto> {
    await this.kbService.assertWritable(kbId);
    await this.kbService.getByIdOrThrow(kbId);

    const result: UpdateEdgesResultDto = { added: 0, deleted: 0, updated: 0, errors: [] };

    const seq = this.sequelize ?? getSequelize();
    await seq.transaction(async (t) => {
      for (const op of req.operations) {
        try {
          await this.applyOperation(kbId, op, t);
          if (op.op === 'add') result.added++;
          else if (op.op === 'delete') result.deleted++;
          else if (op.op === 'update') result.updated++;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          result.errors.push(`[${op.op}] ${msg}`);
        }
      }
    });

    this.cache.invalidatePrefix(`graph:data:${kbId}`);

    if (result.added > 0 || result.deleted > 0) {
      this.bus.publish('graph.generated', {
        kbId: String(kbId),
        nodeCount: 0,
        edgeCount: result.added - result.deleted,
        truncated: false,
        occurredAt: new Date().toISOString(),
      });
    }

    return result;
  }

  /** 单条添加边（委托 updateEdges） */
  public async addEdge(
    kbId: number,
    op: Extract<EdgeOperation, { op: 'add' }>,
  ): Promise<GraphEdge> {
    await this.kbService.assertWritable(kbId);

    // 校验自环
    if (op.sourceDocId === op.targetDocId) {
      throw new BusinessError(ERROR_CODES.GRP002, { sourceDocId: op.sourceDocId });
    }

    // 校验文档存在
    await this.docService.getByIdOrThrow(op.sourceDocId);
    await this.docService.getByIdOrThrow(op.targetDocId);

    // 校验三元组唯一
    const exists = await this.edgeRepo.existsByTriplet(op.sourceDocId, op.targetDocId, op.relationType);
    if (exists) {
      throw new BusinessError(ERROR_CODES.GRB006, {
        source: op.sourceDocId,
        target: op.targetDocId,
        type: op.relationType,
      });
    }

    const edge = await this.edgeRepo.create({
      id: crypto.randomUUID(),
      kbId,
      sourceDocId: op.sourceDocId,
      targetDocId: op.targetDocId,
      relationType: op.relationType,
      relationDesc: op.relationDesc ?? '',
      confidence: op.confidence ?? 1,
      origin: op.origin ?? 'manual',
      isDirected: RELATION_TYPE_DIRECTED[op.relationType] ? 1 : 0,
      sourceTaskId: null,
    } as never);

    this.cache.invalidatePrefix(`graph:data:${kbId}`);
    return edge;
  }

  /** 删除单条边 */
  public async deleteEdge(
    kbId: number,
    edgeId: string,
  ): Promise<DeleteEdgeResultDto> {
    await this.kbService.assertWritable(kbId);

    const edge = await this.edgeRepo.findByIdOrNull(edgeId);
    if (!edge || edge.kbId !== kbId) {
      throw new BusinessError(ERROR_CODES.GRB405, { edgeId });
    }

    await this.edgeRepo.delete({ where: { id: edgeId } });
    this.cache.invalidatePrefix(`graph:data:${kbId}`);

    return { deleted: true };
  }

  /** 导出图谱 */
  public async exportGraph(
    kbId: number,
    req: ExportGraphRequest,
  ): Promise<ExportGraphResultDto> {
    const data = await this.getGraphData(kbId, { minConfidence: req.minConfidence });

    let content: string;
    let filename: string;

    if (req.format === 'dot') {
      content = GraphSerializer.toDot(data, `KB ${kbId}`);
      filename = `graph_${kbId}.dot`;
    } else if (req.format === 'csv') {
      content = GraphSerializer.toCsv(data);
      filename = `graph_${kbId}.csv`;
    } else {
      content = GraphSerializer.toJson(data);
      filename = `graph_${kbId}.json`;
    }

    return { format: req.format, content, filename };
  }

  /** 删除文档关联的所有边（级联清理，幂等） */
  public async deleteEdgesByDoc(kbId: number, docId: string): Promise<number> {
    const count = await this.edgeRepo.deleteByDoc(docId, kbId);
    if (count > 0) {
      this.cache.invalidatePrefix(`graph:data:${kbId}`);
      log.info({ kbId, docId, deleted: count }, '文档关联边已清理');
    }
    return count;
  }

  /** 应用单条操作到事务 */
  private async applyOperation(
    kbId: number,
    op: EdgeOperation,
    transaction: unknown,
  ): Promise<void> {
    if (op.op === 'add') {
      if (op.sourceDocId === op.targetDocId) {
        throw new BusinessError(ERROR_CODES.GRP002, { sourceDocId: op.sourceDocId });
      }
      await this.docService.getByIdOrThrow(op.sourceDocId);
      await this.docService.getByIdOrThrow(op.targetDocId);

      const exists = await this.edgeRepo.existsByTriplet(op.sourceDocId, op.targetDocId, op.relationType);
      if (exists) {
        throw new BusinessError(ERROR_CODES.GRB006, {
          source: op.sourceDocId,
          target: op.targetDocId,
          type: op.relationType,
        });
      }

      await this.edgeRepo.createInTx({
        id: crypto.randomUUID(),
        kbId,
        sourceDocId: op.sourceDocId,
        targetDocId: op.targetDocId,
        relationType: op.relationType,
        relationDesc: op.relationDesc ?? '',
        confidence: op.confidence ?? 1,
        origin: op.origin ?? 'manual',
        isDirected: RELATION_TYPE_DIRECTED[op.relationType] ? 1 : 0,
        sourceTaskId: null,
      } as never, transaction as never);
    } else if (op.op === 'delete') {
      const edge = await this.edgeRepo.findByIdOrNull(op.edgeId);
      if (!edge || edge.kbId !== kbId) {
        throw new BusinessError(ERROR_CODES.GRB405, { edgeId: op.edgeId });
      }
      await this.edgeRepo.delete({ where: { id: op.edgeId }, transaction: transaction as never });
    } else if (op.op === 'update') {
      const edge = await this.edgeRepo.findByIdOrNull(op.edgeId);
      if (!edge || edge.kbId !== kbId) {
        throw new BusinessError(ERROR_CODES.GRB405, { edgeId: op.edgeId });
      }
      const updates: Record<string, unknown> = {};
      if (op.relationType !== undefined) {
        updates.relationType = op.relationType;
        updates.isDirected = RELATION_TYPE_DIRECTED[op.relationType] ? 1 : 0;
      }
      if (op.relationDesc !== undefined) updates.relationDesc = op.relationDesc;
      if (op.confidence !== undefined) updates.confidence = op.confidence;

      if (Object.keys(updates).length > 0) {
        await this.edgeRepo.update(updates, {
          where: { id: op.edgeId },
          transaction: transaction as never,
        });
      }
    }
  }
}
