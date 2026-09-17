// src/server/ai-engine/services/ChunkService.ts
import {
  BusinessError,
  ERROR_CODES,
  childLogger,
} from '../../common/index';
import type { DocumentChunkRepository } from '../repositories/DocumentChunkRepository';
import type { ChunkDto } from '../dto/AiEngineDto';
import { toChunkDto } from '../dto/AiEngineDto';
import { CHUNK_DEFAULTS } from '../types';

const log = childLogger('ai-engine:ChunkService');

export interface ChunkOptions {
  maxChunkChars?: number;
  overlapChars?: number;
}

/**
 * 文档分块服务。将文档文本切分为固定大小的分块，供后续 embedding 与检索使用。
 */
export class ChunkService {
  constructor(
    private readonly chunkRepo: DocumentChunkRepository,
  ) {}

  /**
   * 将文档文本切分为分块，写入 document_chunks 表。
   * 使用滑动窗口策略。
   */
  public async chunkDocument(
    kbId: string,
    docId: string,
    text: string,
    options?: ChunkOptions,
  ): Promise<ChunkDto[]> {
    if (!text || text.trim().length === 0) {
      throw new BusinessError(ERROR_CODES.AIB003, { docId });
    }

    const maxChars = options?.maxChunkChars ?? CHUNK_DEFAULTS.maxChunkChars;
    const overlapChars = options?.overlapChars ?? CHUNK_DEFAULTS.overlapChars;

    // Delete existing chunks for this doc (idempotent re-chunk)
    await this.chunkRepo.deleteByDocId(docId);

    const rawChunks = slidingWindowChunk(text, maxChars, overlapChars);

    const chunkRecords = rawChunks.map((rc, idx) => ({
      docId,
      kbId,
      chunkIndex: idx,
      text: rc.text,
      tokenCount: estimateTokenCount(rc.text),
      pageNo: null as number | null,
      startOffset: rc.startOffset,
      endOffset: rc.endOffset,
      vectorId: null as string | null,
      createdAt: new Date(),
    }));

    if (chunkRecords.length > 0) {
      await this.chunkRepo.bulkCreate(chunkRecords);
    }

    log.info({ docId, kbId, chunkCount: chunkRecords.length }, '文档分块完成');

    const rows = await this.chunkRepo.findByDocId(docId);
    return rows.map(toChunkDto);
  }

  /**
   * 读取文档的全部分块
   */
  public async getChunksByDoc(
    docId: string,
    options?: { limit?: number; offset?: number },
  ): Promise<ChunkDto[]> {
    const chunks = await this.chunkRepo.findByDocId(docId);
    const offset = options?.offset ?? 0;
    const limit = options?.limit ?? chunks.length;
    return chunks.slice(offset, offset + limit).map(toChunkDto);
  }

  /**
   * 删除文档的全部分块，返回删除数量
   */
  public async deleteChunksByDoc(docId: string): Promise<number> {
    return this.chunkRepo.deleteByDocId(docId);
  }
}

// ── 模块级工具 ─────────────────────────────────────────────────────────────

interface RawChunk {
  text: string;
  startOffset: number;
  endOffset: number;
}

/** 滑动窗口的硬上限步数：正常文档远达不到，仅作为死循环防御闸 */
const MAX_CHUNK_STEPS = 100_000;

/**
 * 滑动窗口分块。
 *
 * 推进不变量（必须恒成立，否则死循环 → 堆涨满 OOM）：
 * 每次迭代 start 严格单调递增，直到覆盖到文本末尾。
 */
function slidingWindowChunk(text: string, maxChars: number, overlapChars: number): RawChunk[] {
  if (text.length <= maxChars) {
    return [{ text, startOffset: 0, endOffset: text.length }];
  }

  const chunks: RawChunk[] = [];

  // 非法配置防御：overlap >= maxChars 时「重叠窗」退化为「无前进窗」，
  // 不钳制会死循环或静默丢尾部文本。钳制到 maxChars/2（业界常规上限），
  // 默认配置（1000/200）不受影响。
  const overlap = Math.max(0, Math.min(overlapChars, Math.floor(maxChars / 2)));

  let start = 0;
  let steps = 0;

  while (start < text.length) {
    if (++steps > MAX_CHUNK_STEPS) {
      throw new Error(
        `slidingWindowChunk: 步数超过 ${MAX_CHUNK_STEPS}（text=${text.length}, maxChars=${maxChars}, overlapChars=${overlapChars}, start=${start}），分块推进失效`,
      );
    }

    let end = Math.min(start + maxChars, text.length);

    // Try to break at a sentence boundary
    if (end < text.length) {
      const slice = text.slice(start, end);
      const lastPeriod = Math.max(slice.lastIndexOf('。'), slice.lastIndexOf('.'), slice.lastIndexOf('\n'));
      if (lastPeriod > maxChars * 0.5) {
        end = start + lastPeriod + 1;
      }
    }

    chunks.push({
      text: text.slice(start, end).trim(),
      startOffset: start,
      endOffset: end,
    });

    // 末块已覆盖到文本末尾：无需再切，循环终止。
    // （若不 break，当 text.length - start === overlapChars 时 start 原地不动 → 死循环）
    if (end >= text.length) break;

    const next = end - overlap;
    // 防回退：块长小于重叠量时再切只会产出重复块，直接终止。
    if (next <= start) break;

    start = next;
  }

  return chunks.filter((c) => c.text.length > 0);
}

/**
 * 粗略 token 估算
 */
function estimateTokenCount(text: string): number {
  const cjkChars = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) ?? []).length;
  const otherChars = text.length - cjkChars;
  return Math.ceil(cjkChars / 1.5 + otherChars / 4);
}
