// src/server/ai-engine/services/RetrievalService.ts
import {
  childLogger,
  getVectorDb,
  ERROR_CODES,
  ExternalFailureError,
} from '../../common/index';
import type { ProviderRegistry } from '../providers/ProviderRegistry';
import type { RetrievalHitDto, RetrievalResultDto, SimilarDocDto } from '../dto/AiEngineDto';
import { l2Normalize, l2DistanceToCosine } from './vectorMath';

const log = childLogger('ai-engine:RetrievalService');

const DEFAULT_TOP_K = 5;
const DEFAULT_PERSONAL_WEIGHT = 0.3;
const DEFAULT_CHUNKS_WEIGHT = 0.7;

/**
 * 检索服务。基于 sqlite-vec 的 KNN 检索 + 加权融合。
 */
export class RetrievalService {
  constructor(
    private readonly providerRegistry: ProviderRegistry,
  ) {}

  /**
   * KNN 检索：同时查询 vec_chunks 和 vec_personal，按权重融合分数。
   */
  public async retrieve(
    query: string,
    kbId: string,
    options?: {
      topK?: number;
      chunksWeight?: number;
      personalWeight?: number;
    },
  ): Promise<RetrievalResultDto> {
    const topK = options?.topK ?? DEFAULT_TOP_K;
    const chunksWeight = options?.chunksWeight ?? DEFAULT_CHUNKS_WEIGHT;
    const personalWeight = options?.personalWeight ?? DEFAULT_PERSONAL_WEIGHT;

    const queryStart = Date.now();

    // Embed query
    // 降级策略：embedding 不可用时（服务商无 embedding 模型 / 网络异常 / 配置了
    // 非向量模型）返回空命中，由上层 ChatService 走「无检索直答」，
    // 绝不让整条问答链路 500——这是 #3「AI 问答 100% 不可用」的关键容错点。
    let queryVector: number[] | undefined;
    try {
      const provider = await this.providerRegistry.resolveEmbedding(kbId);
      const embedResult = await provider.embed([query]);
      queryVector = embedResult.vectors[0];
    } catch (err) {
      log.warn({ kbId, err }, '向量召回不可用，降级为无检索问答');
    }
    const queryEmbeddingMs = Date.now() - queryStart;
    if (!queryVector) {
      return { hits: [], queryEmbeddingMs, searchMs: 0, totalMs: Date.now() - queryStart };
    }

    const db = getVectorDb();
    const queryBuf = queryVectorToBuffer(queryVector);

    const searchStart = Date.now();

    // Search vec_chunks
    const chunkHits = searchVecTable(
      db, 'vec_chunks', queryBuf, kbId, topK * 2, chunksWeight,
    );

    // Search vec_personal
    const personalHits = searchVecTable(
      db, 'vec_personal', queryBuf, kbId, topK * 2, personalWeight,
    );

    // Merge and deduplicate by chunkId
    const merged = mergeHits(chunkHits, personalHits, topK);
    const searchMs = Date.now() - searchStart;

    const totalMs = Date.now() - queryStart;

    log.info({
      kbId,
      chunkHits: chunkHits.length,
      personalHits: personalHits.length,
      mergedHits: merged.length,
      queryEmbeddingMs,
      searchMs,
      totalMs,
    }, '检索完成');

    return {
      hits: merged,
      queryEmbeddingMs,
      searchMs,
      totalMs,
    };
  }

  /**
   * 图谱构建用的成对检索
   */
  public async retrieveForPair(
    docIdA: string,
    docIdB: string,
    options?: { topK?: number },
  ): Promise<{ hitsA: RetrievalHitDto[]; hitsB: RetrievalHitDto[]; score: number }> {
    const topK = options?.topK ?? DEFAULT_TOP_K;
    const db = getVectorDb();

    // Get chunks for each document
    const hitsA = getChunksByDocId(db, docIdA, topK);
    const hitsB = getChunksByDocId(db, docIdB, topK);

    // Compute cosine similarity between top chunks
    let maxScore = 0;
    for (const hA of hitsA.slice(0, 3)) {
      for (const hB of hitsB.slice(0, 3)) {
        const vecA = getEmbeddingFromTable(db, 'vec_chunks', hA.chunkId);
        const vecB = getEmbeddingFromTable(db, 'vec_chunks', hB.chunkId);
        if (vecA && vecB) {
          const score = cosineSimilarity(vecA, vecB);
          if (score > maxScore) maxScore = score;
        }
      }
    }

    return { hitsA, hitsB, score: maxScore };
  }

  /**
   * 文档级相似度搜索
   */
  public async findSimilarDocuments(req: {
    query: string;
    kbId: string;
    topK?: number;
    /**
     * embedding 不可用时是否抛错（默认 false）。
     *
     * - `false`：静默返回 `[]`。用于 RAG 问答链路——降级为「无检索直答」，
     *   绝不让整条问答链路 500。这是既定的容错设计，不可改动。
     * - `true`：抛出 `AIF005`。用于**图谱关系抽取**这类场景——
     *   召回为空即等价于整条链路失效，若同样静默返回 `[]`，任务会被标记
     *   `completed / 100%` 却产出 0 条边，界面只显示「N 节点 / 0 关系」，
     *   用户无从区分「AI 服务挂了」与「这些文档确实没关系」（缺陷：失败静默）。
     */
    throwOnUnavailable?: boolean;
  }): Promise<SimilarDocDto[]> {
    const topK = req.topK ?? 10;

    let queryVector: number[] | undefined;
    try {
      const provider = await this.providerRegistry.resolveEmbedding(req.kbId);
      const embedResult = await provider.embed([req.query]);
      queryVector = embedResult.vectors[0];
    } catch (err) {
      // embedding 不可用时（未配置向量模型 / 服务商不支持 / 网络异常 / 本地
      // 模型未下载完成或加载失败）
      log.warn(
        { module: 'ai-engine:RetrievalService', kbId: req.kbId, err },
        '向量召回不可用，降级为无检索问答',
      );
      if (req.throwOnUnavailable) {
        throw new ExternalFailureError(ERROR_CODES.AIF005, {
          operation: 'embed',
          kbId: req.kbId,
        });
      }
      return [];
    }
    if (!queryVector) {
      if (req.throwOnUnavailable) {
        throw new ExternalFailureError(ERROR_CODES.AIF005, {
          operation: 'embed',
          kbId: req.kbId,
        });
      }
      return [];
    }

    const db = getVectorDb();
    const queryBuf = queryVectorToBuffer(queryVector);

    const hits = searchVecTable(db, 'vec_chunks', queryBuf, req.kbId, topK * 5, 1.0);

    // Group by docId and take best score per doc
    const docScores = new Map<string, RetrievalHitDto>();
    for (const hit of hits) {
      const existing = docScores.get(hit.docId);
      if (!existing || hit.score > existing.score) {
        docScores.set(hit.docId, hit);
      }
    }

    // Sort by score desc and take topK
    const results = [...docScores.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);

    return results.map((r) => ({
      docId: r.docId,
      kbId: r.kbId,
      relPath: '',
      name: '',
      score: r.score,
      summary: null,
    }));
  }
}

// ── 模块级工具 ─────────────────────────────────────────────────────────────

function searchVecTable(
  db: ReturnType<typeof getVectorDb>,
  tableName: string,
  queryBuf: Buffer,
  kbId: string,
  limit: number,
  weight: number,
): RetrievalHitDto[] {
  try {
    // Check table exists
    const tableInfo = db.prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name = ?`,
    ).get(tableName) as { name: string } | undefined;
    if (!tableInfo) return [];

    // vec_personal 不含 chunk 元数据列，按表选择字段，避免引用不存在的列导致查询失败
    const selectCols =
      tableName === 'vec_chunks'
        ? 'id, text, kb_id, doc_id, chunk_index, start_offset, end_offset'
        : 'id, text, kb_id, namespace';
    const rows = db.prepare(
      `SELECT ${selectCols}, distance
       FROM ${tableName}
       WHERE kb_id = ? AND embedding MATCH ?
       ORDER BY distance
       LIMIT ?`,
    ).all(kbId, queryBuf, limit) as Array<{
      id: string;
      text: string;
      kb_id: string;
      doc_id?: string;
      chunk_index?: number;
      start_offset?: number;
      end_offset?: number;
      namespace?: string;
      distance: number;
    }>;

    return rows.map((r) => ({
      chunkId: r.id,
      docId: r.doc_id ?? '',
      kbId: r.kb_id,
      text: r.text,
      // vec0 distance 是 L2 距离，需按单位向量关系换算为余弦相似度：
      //   d² = 2 − 2cos  ⟹  cos = 1 − d²/2
      // 旧实现用 `1 - d` 线性翻转，系统性低估相似度（详见 vectorMath.ts 注释中的实测对照）。
      score: weight * l2DistanceToCosine(r.distance),
      pageNo: null,
      startOffset: r.start_offset ?? 0,
      endOffset: r.end_offset ?? 0,
      source: tableName === 'vec_chunks' ? 'vec_chunks' as const : 'vec_personal' as const,
    }));
  } catch (err) {
    log.warn({ err, tableName, kbId }, '向量检索失败，表可能不存在');
    return [];
  }
}

function getChunksByDocId(
  db: ReturnType<typeof getVectorDb>,
  docId: string,
  limit: number,
): RetrievalHitDto[] {
  try {
    const tableInfo = db.prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name = 'vec_chunks'`,
    ).get() as { name: string } | undefined;
    if (!tableInfo) return [];

    const rows = db.prepare(
      `SELECT id, text, kb_id, doc_id, chunk_index, start_offset, end_offset
       FROM vec_chunks
       WHERE doc_id = ?
       ORDER BY chunk_index ASC
       LIMIT ?`,
    ).all(docId, limit) as Array<{
      id: string;
      text: string;
      kb_id: string;
      doc_id: string;
      chunk_index: number;
      start_offset: number;
      end_offset: number;
    }>;

    return rows.map((r) => ({
      chunkId: r.id,
      docId: r.doc_id,
      kbId: r.kb_id,
      text: r.text,
      score: 1.0,
      pageNo: null,
      startOffset: r.start_offset ?? 0,
      endOffset: r.end_offset ?? 0,
      source: 'vec_chunks' as const,
    }));
  } catch {
    return [];
  }
}

function getEmbeddingFromTable(
  db: ReturnType<typeof getVectorDb>,
  tableName: string,
  id: string,
): number[] | null {
  try {
    const row = db.prepare(
      `SELECT embedding FROM ${tableName} WHERE id = ?`,
    ).get(id) as { embedding: Buffer } | undefined;
    if (!row) return null;
    return bufferToFloat32(row.embedding);
  } catch {
    return null;
  }
}

function mergeHits(
  chunkHits: RetrievalHitDto[],
  personalHits: RetrievalHitDto[],
  topK: number,
): RetrievalHitDto[] {
  const byChunkId = new Map<string, RetrievalHitDto>();

  for (const hit of chunkHits) {
    byChunkId.set(hit.chunkId, hit);
  }
  for (const hit of personalHits) {
    const existing = byChunkId.get(hit.chunkId);
    if (existing) {
      // Same chunk found in both: add scores
      existing.score += hit.score;
    } else {
      byChunkId.set(hit.chunkId, hit);
    }
  }

  return [...byChunkId.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * 查询向量序列化入口：**先 L2 归一化再序列化**。
 *
 * 库内向量写入时已归一化（EmbeddingService.normalizedEmbeddingToBuffer），
 * 查询端也必须归一化，否则 `l2DistanceToCosine` 的换算不再精确。
 * 归一化不改变 L2 检索的排序（‖q−d‖² = ‖q‖² + 1 − 2q·d，‖d‖²=1 为常数），
 * 因此不影响召回集合，只保证分数换算准确。
 */
function queryVectorToBuffer(arr: number[]): Buffer {
  const buf = Buffer.alloc(arr.length * 4);
  const normalized = l2Normalize(arr);
  for (let i = 0; i < normalized.length; i++) {
    buf.writeFloatLE(normalized[i], i * 4);
  }
  return buf;
}

function bufferToFloat32(buf: Buffer): number[] {
  const arr: number[] = [];
  for (let i = 0; i < buf.length; i += 4) {
    arr.push(buf.readFloatLE(i));
  }
  return arr;
}
