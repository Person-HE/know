// src/server/graph/services/RelationExtractService.ts
import {
  BusinessError,
  ExternalFailureError,
  ERROR_CODES,
  childLogger,
} from '../../common/index';
import type { GraphEdgeRepository } from '../repositories/GraphEdgeRepository';
import type { DocumentService } from '../../kb-doc/services/DocumentService';
import type { Document } from '../../kb-doc/models/Document';
import {
  RELATION_TYPES,
  RELATION_TYPE_ALIASES,
  type RelationType,
} from '../models/graphEnums';
import type {
  CandidatePairDto,
  CandidateUnitDto,
  CandidatePlanDto,
  RelationJudgementDto,
  PendingEdgeDto,
} from '../dto/ExtractionDto';
import { RelationPromptBuilder } from './RelationPromptBuilder';

const log = childLogger('graph:extract');

/** 向量检索服务接口（依赖倒置） */
export interface IRetrievalService {
  findSimilar(docId: string, topK: number): Promise<Array<{ docId: string; score: number }>>;
}

/** LLM Provider 工厂接口 */
export interface ILLMProviderFactory {
  create(): {
    chat(params: { system: string; user: string }): Promise<string>;
  };
}

/** Token 估算器接口 */
export interface ITokenEstimator {
  estimate(text: string): number;
}

/** 处理进度钩子 */
export interface ExtractionHooks {
  onProgress?: (processed: number, total: number, current: string) => void;
  onPauseCheck?: () => void;
}

/** 关系抽取服务：Phase 1 向量召回 + Phase 2 LLM 判断 */
export class RelationExtractService {
  public constructor(
    private readonly edgeRepo: GraphEdgeRepository,
    private readonly docService: DocumentService,
    private readonly retrievalService: IRetrievalService,
    private readonly llmProviderFactory: ILLMProviderFactory,
    private readonly tokenEstimator: ITokenEstimator,
  ) {}

  /**
   * Phase 1：为每篇文档召回 top-M 近邻，去重生成候选对。
   */
  public async buildCandidatePairs(
    kbId: number,
    docs: Document[],
    topM: number = 50,
    simThreshold: number = 0.3,
  ): Promise<CandidatePlanDto> {
    const seenPairs = new Set<string>();
    const pairByDoc = new Map<string, CandidatePairDto[]>();
    let totalPairs = 0;
    let recallFailures = 0;
    let lastErr: unknown = null;

    for (const doc of docs) {
      try {
        const neighbors = await this.retrievalService.findSimilar(doc.id, topM);
        for (const nb of neighbors) {
          if (nb.docId === doc.id) continue;
          if (nb.score < simThreshold) continue;

          // 归一化对：字典序小的在前
          const [idA, idB] = doc.id < nb.docId ? [doc.id, nb.docId] : [nb.docId, doc.id];
          const pairKey = `${idA}:${idB}`;
          if (seenPairs.has(pairKey)) continue;
          seenPairs.add(pairKey);

          const pair: CandidatePairDto = { docIdA: idA, docIdB: idB, similarity: nb.score };
          const arrA = pairByDoc.get(idA) ?? [];
          arrA.push(pair);
          pairByDoc.set(idA, arrA);
          const arrB = pairByDoc.get(idB) ?? [];
          arrB.push(pair);
          pairByDoc.set(idB, arrB);
          totalPairs++;
        }
      } catch (err) {
        recallFailures++;
        lastErr = err;
        log.warn({ err, docId: doc.id }, '向量召回失败，跳过该文档');
      }
    }

    // 全部文档的向量召回都失败 == embedding 服务整体不可用（如本地模型未就绪）。
    // 此时若继续返回空候选对，任务会被标记 completed/100% 却产出 0 条边，
    // 界面只显示「N 节点 / 0 关系」，用户无法区分「AI 挂了」与「确实没关系」。
    // 必须抛出，让任务进入 failed 并给出可行动提示（GRF005）。
    if (docs.length > 0 && recallFailures === docs.length) {
      log.error(
        { kbId, docCount: docs.length, recallFailures, err: lastErr },
        '向量召回全部失败，AI 服务不可用，图谱生成中止',
      );
      throw new ExternalFailureError(ERROR_CODES.GRF005, {
        kbId,
        docCount: docs.length,
      });
    }

    const units: CandidateUnitDto[] = [];
    for (const [docId, pairs] of pairByDoc) {
      units.push({ docId, pairs });
    }

    log.info(
      { totalPairs, docCount: units.length, recallFailures },
      '候选对构建完成',
    );
    return { units, totalPairs };
  }

  /**
   * Phase 2：对单对文档调用 LLM 判断关系。
   */
  public async extractRelation(
    kbId: number,
    pair: CandidatePairDto,
  ): Promise<RelationJudgementDto | null> {
    const [docA, docB] = await Promise.all([
      this.docService.getByIdOrThrow(pair.docIdA),
      this.docService.getByIdOrThrow(pair.docIdB),
    ]);

    const textA = this.truncateText(docA.parsedText ?? docA.name, 2000);
    const textB = this.truncateText(docB.parsedText ?? docB.name, 2000);

    const tokenEst = this.tokenEstimator.estimate(textA + textB);
    if (tokenEst > 6000) {
      log.debug({ docA: docA.id, docB: docB.id, tokens: tokenEst }, 'token 超限，跳过');
      return null;
    }

    const { system, user } = RelationPromptBuilder.buildRelationJudgmentPrompt(
      textA, textB, docA.name, docB.name,
    );

    try {
      const llm = this.llmProviderFactory.create();
      const raw = await llm.chat({ system, user });
      const parsed = this.parseLlmResponse(raw);
      return parsed;
    } catch (err) {
      log.warn({ err, docA: docA.id, docB: docB.id }, 'LLM 关系判断失败');
      return null;
    }
  }

  /**
   * 处理单文档的所有候选对，产出待落库边。
   */
  public async extractForDocument(
    kbId: number,
    doc: Document,
    unit: CandidateUnitDto,
    hooks?: ExtractionHooks,
    taskId?: string,
  ): Promise<PendingEdgeDto[]> {
    const pending: PendingEdgeDto[] = [];

    for (const pair of unit.pairs) {
      hooks?.onPauseCheck?.();

      const judgement = await this.extractRelation(kbId, pair);
      if (!judgement || !judgement.relationType) continue;

      const normalizedType = this.normalizeRelationType(judgement.relationType);
      if (!normalizedType) continue;
      if (judgement.confidence < 0.5) continue;

      const directed = RELATION_TYPES.includes(normalizedType as RelationType);
      let sourceId = pair.docIdA;
      let targetId = pair.docIdB;
      // 非定向关系：确保字典序一致
      if (!directed) {
        [sourceId, targetId] = sourceId < targetId ? [sourceId, targetId] : [targetId, sourceId];
      }

      pending.push({
        sourceDocId: sourceId,
        targetDocId: targetId,
        relationType: normalizedType,
        relationDesc: judgement.description.slice(0, 1024),
        confidence: Math.round(judgement.confidence * 10000) / 10000,
        origin: 'ai',
        sourceTaskId: taskId ?? null,
      });
    }

    return pending;
  }

  /** 解析 LLM JSON 响应 */
  private parseLlmResponse(raw: string): RelationJudgementDto | null {
    try {
      // 尝试提取 JSON 块
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (!jsonMatch) return null;

      const obj = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
      const relationType = typeof obj.relationType === 'string' ? obj.relationType : null;
      const confidence = typeof obj.confidence === 'number' ? obj.confidence : 0;
      const description = typeof obj.description === 'string' ? obj.description : '';

      return {
        relationType,
        confidence: Math.max(0, Math.min(1, confidence)),
        description: description.slice(0, 1024),
      };
    } catch {
      return null;
    }
  }

  /** 规范化关系类型（支持别名 → 标准枚举） */
  private normalizeRelationType(raw: string): RelationType | null {
    const lower = raw.toLowerCase().trim();
    if ((RELATION_TYPES as readonly string[]).includes(lower)) {
      return lower as RelationType;
    }
    const aliased = RELATION_TYPE_ALIASES[raw] ?? RELATION_TYPE_ALIASES[lower];
    return aliased ?? null;
  }

  /** 截断文本 */
  private truncateText(text: string, maxChars: number): string {
    return text.length > maxChars ? text.slice(0, maxChars) : text;
  }
}
