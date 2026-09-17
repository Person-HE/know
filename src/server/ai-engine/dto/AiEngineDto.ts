// src/server/ai-engine/dto/AiEngineDto.ts
import type { TokenUsage } from '../types';

/** 文档分块 DTO */
export interface ChunkDto {
  id: string;
  docId: string;
  kbId: string;
  chunkIndex: number;
  text: string;
  tokenCount: number;
  pageNo: number | null;
  startOffset: number;
  endOffset: number;
  vectorId: string | null;
  createdAt: string;
}

export function toChunkDto(row: {
  id: string;
  docId: string;
  kbId: string;
  chunkIndex: number;
  text: string;
  tokenCount: number;
  pageNo?: number | null;
  startOffset: number;
  endOffset: number;
  vectorId?: string | null;
  createdAt: Date;
}): ChunkDto {
  return {
    id: row.id,
    docId: row.docId,
    kbId: row.kbId,
    chunkIndex: row.chunkIndex,
    text: row.text,
    tokenCount: row.tokenCount,
    pageNo: row.pageNo ?? null,
    startOffset: row.startOffset,
    endOffset: row.endOffset,
    vectorId: row.vectorId ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** 蒸馏结果 DTO */
export interface DistillResultDto {
  docId: string;
  kbId: string;
  summary: string;
  curatorNote: string;
  tokenUsage: TokenUsage;
  elapsedMs: number;
}

/** 引用 DTO */
export interface CitationDto {
  citationId: string;
  chunkId: string;
  docId: string;
  text: string;
  score: number;
  pageNo: number | null;
  startOffset: number;
  endOffset: number;
}

/** 聊天回答 DTO */
export interface ChatAnswerDto {
  answer: string;
  citations: CitationDto[];
  sessionId: string;
  tokenUsage: TokenUsage;
  elapsedMs: number;
}

/** 成本估算 DTO */
export interface CostEstimateDto {
  estimatedPromptTokens: number;
  estimatedCompletionTokens: number;
  estimatedTotalTokens: number;
  model: string;
  costUsd: number | null;
}

/** 检索命中 DTO */
export interface RetrievalHitDto {
  chunkId: string;
  docId: string;
  kbId: string;
  text: string;
  score: number;
  pageNo: number | null;
  startOffset: number;
  endOffset: number;
  source: 'vec_chunks' | 'vec_personal';
}

/** 检索结果 DTO */
export interface RetrievalResultDto {
  hits: RetrievalHitDto[];
  queryEmbeddingMs: number;
  searchMs: number;
  totalMs: number;
}

/** 向量写入结果 */
export interface EmbedChunksResult {
  embedded: number;
  failed: number;
}

/** 文档相似度 DTO */
export interface SimilarDocDto {
  docId: string;
  kbId: string;
  relPath: string;
  name: string;
  score: number;
  summary: string | null;
}

/**
 * 会话摘要 DTO。
 * 系统没有独立的会话表——会话即 `chat_messages.session_id`，
 * 因此本 DTO 字段全部由消息表聚合派生（条数 / 首条提问 / 首末消息时间）。
 */
export interface ChatSessionSummaryDto {
  /** 会话 id（= chat_messages.session_id） */
  id: string;
  kbId: string;
  /** 该会话的消息条数（user + assistant + system 合计） */
  messageCount: number;
  /** 会话标题：首条 user 消息；无 user 消息时为 null */
  title: string | null;
  createdAt: string;
  updatedAt: string;
}
