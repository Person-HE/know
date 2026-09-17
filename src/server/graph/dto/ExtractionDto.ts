// src/server/graph/dto/ExtractionDto.ts
import { z } from 'zod';

/** 候选对（Phase 1 向量召回产出） */
export interface CandidatePairDto {
  docIdA: string;
  docIdB: string;
  similarity: number;
}

/** 候选处理单元（单文档视角的候选对集合） */
export interface CandidateUnitDto {
  docId: string;
  pairs: CandidatePairDto[];
}

/** 候选计划（全部候选按文档分组） */
export interface CandidatePlanDto {
  units: CandidateUnitDto[];
  totalPairs: number;
}

/** LLM 关系判断结果 */
export interface RelationJudgementDto {
  relationType: string | null;
  confidence: number;
  description: string;
}

/** 待落库边（Phase 2 产出） */
export interface PendingEdgeDto {
  sourceDocId: string;
  targetDocId: string;
  relationType: string;
  relationDesc: string;
  confidence: number;
  origin: 'ai';
  sourceTaskId: string | null;
}

/** Zod schemas */
export const candidatePairSchema = z.object({
  docIdA: z.string(),
  docIdB: z.string(),
  similarity: z.number(),
});

export const candidateUnitSchema = z.object({
  docId: z.string(),
  pairs: z.array(candidatePairSchema),
});

export const candidatePlanSchema = z.object({
  units: z.array(candidateUnitSchema),
  totalPairs: z.number(),
});

export const relationJudgementSchema = z.object({
  relationType: z.string().nullable(),
  confidence: z.number().min(0).max(1),
  description: z.string(),
});

export const pendingEdgeSchema = z.object({
  sourceDocId: z.string(),
  targetDocId: z.string(),
  relationType: z.string(),
  relationDesc: z.string(),
  confidence: z.number().min(0).max(1),
  origin: z.literal('ai'),
  sourceTaskId: z.string().nullable(),
});
