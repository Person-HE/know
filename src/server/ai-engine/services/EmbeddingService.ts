// src/server/ai-engine/services/EmbeddingService.ts
import {
  ExternalFailureError,
  ERROR_CODES,
  childLogger,
  getVectorDb,
} from '../../common/index';
import type { ProviderRegistry } from '../providers/ProviderRegistry';
import type { ChunkDto, EmbedChunksResult } from '../dto/AiEngineDto';
import type { EmbeddingResult } from '../types';
import { l2Normalize } from './vectorMath';

const log = childLogger('ai-engine:EmbeddingService');

const MAX_BATCH_SIZE = 100;
const EMBEDDING_TABLE_PERSONAL = 'vec_personal';
const EMBEDDING_TABLE_CHUNKS = 'vec_chunks';

/**
 * 向量化服务。负责将文本 embedding 并写入 sqlite-vec 表。
 */
export class EmbeddingService {
  constructor(
    private readonly providerRegistry: ProviderRegistry,
  ) {}

  /**
   * 批量 embedding 文本并写入 vec_personal 表
   */
  public async embed(
    texts: string[],
    options: { kbId: string; namespace?: string },
  ): Promise<EmbeddingResult> {
    if (texts.length === 0) {
      throw new Error('embed: texts array is empty');
    }

    const provider = await this.providerRegistry.resolveEmbedding(options.kbId);
    const startTime = Date.now();

    const result = await provider.embed(texts);
    const embedMs = Date.now() - startTime;

    // Write to vec_personal
    const db = getVectorDb();
    const dim = result.dim;
    const namespace = options.namespace ?? 'default';

    ensureVecTable(db, EMBEDDING_TABLE_PERSONAL, dim);

    const insertStmt = db.prepare(
      `INSERT INTO ${EMBEDDING_TABLE_PERSONAL} (id, namespace, embedding, text, kb_id)
       VALUES (?, ?, ?, ?, ?)`,
    );

    const insertMany = db.transaction((rows: Array<{ id: string; namespace: string; embedding: Buffer; text: string; kbId: string }>) => {
      for (const row of rows) {
        insertStmt.run(row.id, row.namespace, row.embedding, row.text, row.kbId);
      }
    });

    const rows = texts.map((text, i) => ({
      id: `personal_${options.kbId}_${Date.now()}_${i}`,
      namespace,
      embedding: normalizedEmbeddingToBuffer(result.vectors[i] ?? []),
      text,
      kbId: options.kbId,
    }));

    insertMany(rows);

    log.info({
      kbId: options.kbId,
      count: texts.length,
      dim,
      embedMs,
    }, '向量化写入 vec_personal 完成');

    return result;
  }

  /**
   * 批量 embedding chunks 并写入 vec_chunks 表
   */
  public async embedChunks(
    kbId: string,
    chunks: ChunkDto[],
    options?: { batchSize?: number },
  ): Promise<EmbedChunksResult> {
    const batchSize = options?.batchSize ?? MAX_BATCH_SIZE;
    const provider = await this.providerRegistry.resolveEmbedding(kbId);
    const db = getVectorDb();

    let embedded = 0;
    let failed = 0;
    let tableEnsured = false;

    // Process in batches
    for (let i = 0; i < chunks.length; i += batchSize) {
      const batch = chunks.slice(i, i + batchSize);
      const texts = batch.map((c) => c.text);

      try {
        const result = await provider.embed(texts);

        if (!tableEnsured) {
          ensureVecTable(db, EMBEDDING_TABLE_CHUNKS, result.dim);
          tableEnsured = true;
        }

        const insertStmt = db.prepare(
          `INSERT INTO ${EMBEDDING_TABLE_CHUNKS} (id, embedding, text, doc_id, kb_id, chunk_index, start_offset, end_offset)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );

        // vec0 的 INTEGER 元数据列必须以 BigInt 绑定（JS number 会被当成 FLOAT 导致写入失败），
        // 且 vec0 不允许 NULL 元数据列，故 page_no 不存入向量表（关系表 document_chunks 仍保留）。
        const insertBatch = db.transaction((rows: Array<{
          id: string; embedding: Buffer; text: string;
          docId: string; kbId: string; chunkIndex: bigint;
          startOffset: bigint; endOffset: bigint;
        }>) => {
          for (const row of rows) {
            insertStmt.run(
              row.id, row.embedding, row.text,
              row.docId, row.kbId, row.chunkIndex,
              row.startOffset, row.endOffset,
            );
          }
        });

        const rows = batch.map((chunk, j) => ({
          id: chunk.id,
          embedding: normalizedEmbeddingToBuffer(result.vectors[j] ?? []),
          text: chunk.text,
          docId: chunk.docId,
          kbId: chunk.kbId,
          chunkIndex: BigInt(chunk.chunkIndex),
          startOffset: BigInt(chunk.startOffset),
          endOffset: BigInt(chunk.endOffset),
        }));

        insertBatch(rows);
        embedded += batch.length;
      } catch (err) {
        failed += batch.length;
        log.error({ err, kbId, batchSize: batch.length }, '批量向量化失败');
      }
    }

    log.info({ kbId, embedded, failed, total: chunks.length }, '批量向量化完成');
    return { embedded, failed };
  }

  /**
   * 单条「记忆/画像」向量化：写入 vec_personal 并返回行 id。
   * 供 draft-profile 的画像/认知持久化使用。
   */
  public async embedRemember(
    text: string,
    options: { kbId: string; namespace?: string },
  ): Promise<string> {
    if (!text || text.trim().length === 0) {
      throw new Error('embedRemember: text is empty');
    }
    const provider = await this.providerRegistry.resolveEmbedding(options.kbId);
    const result = await provider.embed([text]);
    const vector = result.vectors[0];
    if (!vector) {
      throw new ExternalFailureError(ERROR_CODES.AIF007, { reason: 'empty embedding' });
    }
    const db = getVectorDb();
    const dim = result.dim;
    const namespace = options.namespace ?? 'default';
    ensureVecTable(db, EMBEDDING_TABLE_PERSONAL, dim);
    const id = `personal_${options.kbId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    db.prepare(
      `INSERT INTO ${EMBEDDING_TABLE_PERSONAL} (id, namespace, embedding, text, kb_id)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(id, namespace, normalizedEmbeddingToBuffer(vector), text, options.kbId);
    return id;
  }

  /**
   * 删除单条「记忆/画像」向量（缺陷 P3-1：删除认知记录后同步清理 vec_personal，避免孤儿向量）。
   */
  public removeRemember(vectorId: string): void {
    if (!vectorId) return;
    try {
      const db = getVectorDb();
      const res = db.prepare(`DELETE FROM ${EMBEDDING_TABLE_PERSONAL} WHERE id = ?`).run(vectorId);
      if (res.changes > 0) {
        log.info({ vectorId }, '已清理 vec_personal 向量');
      }
    } catch (err) {
      log.warn({ err, vectorId }, '清理 vec_personal 向量失败（非致命）');
    }
  }

  /**
   * 获取模型维度信息
   */
  public async getModelDimension(kbId?: string): Promise<{
    dimension: number;
    model: string;
    consistent: boolean;
  }> {
    const provider = await this.providerRegistry.resolveEmbedding(kbId);
    const dimension = provider.getDimension();
    return {
      dimension,
      model: provider.displayName,
      consistent: true,
    };
  }
}

// ── 模块级工具 ─────────────────────────────────────────────────────────────

function ensureVecTable(db: ReturnType<typeof getVectorDb>, tableName: string, dim: number): void {
  // Check if table exists
  const tableInfo = db.prepare(
    `SELECT name FROM sqlite_master WHERE type='table' AND name = ?`,
  ).get(tableName) as { name: string } | undefined;

  if (!tableInfo) {
    // vec_chunks 需承载 chunk 元数据列；vec_personal 承载 namespace。
    // 注意：vec0 向量列必须用 ${dim} 模板插值，FLOAT[$dim] 会被当成字面量导致建表失败。
    const columns =
      tableName === EMBEDDING_TABLE_CHUNKS
        ? `id TEXT PRIMARY KEY,
           embedding FLOAT[${dim}],
           text TEXT,
           doc_id TEXT,
           kb_id TEXT,
           chunk_index INTEGER,
           start_offset INTEGER,
           end_offset INTEGER`
        : `id TEXT PRIMARY KEY,
           embedding FLOAT[${dim}],
           namespace TEXT,
           text TEXT,
           kb_id TEXT`;
    db.exec(`CREATE VIRTUAL TABLE ${tableName} USING vec0(${columns})`);
  }
}

function float32ToBuffer(arr: number[]): Buffer {
  const buf = Buffer.alloc(arr.length * 4);
  for (let i = 0; i < arr.length; i++) {
    buf.writeFloatLE(arr[i], i * 4);
  }
  return buf;
}

/**
 * 写入向量表的唯一入口：**先 L2 归一化再序列化**。
 *
 * 归一化是「L2 距离 ⇄ 余弦相似度」换算成立的前提（见 vectorMath.ts）。
 * Ollama nomic-embed-text 的输出本身已是单位向量（实测 norm=1.000000），
 * 此处归一化对它等价恒等；但对未归一化的第三方 embedding 模型则是必需的正确性保障。
 */
function normalizedEmbeddingToBuffer(arr: number[]): Buffer {
  return float32ToBuffer(l2Normalize(arr));
}
