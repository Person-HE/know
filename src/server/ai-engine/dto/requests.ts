// src/server/ai-engine/dto/requests.ts
import { z } from 'zod';

/** POST /api/v1/knowledge-bases/:kbId/ask */
export const askSchema = z
  .object({
    query: z.string().trim().min(1, 'query 不能为空').max(4000, 'query 过长'),
    sessionId: z.string().trim().min(1).max(128).optional(),
    topK: z.number().int().min(1).max(50).default(5),
    temperature: z.number().min(0).max(2).default(0.7),
    maxTokens: z.number().int().min(1).max(16384).optional(),
  })
  .strict();
export type AskRequest = z.infer<typeof askSchema>;

/** POST /api/v1/knowledge-bases/:kbId/distill */
export const distillSchema = z
  .object({
    docId: z.string().trim().min(1),
    mode: z.enum(['summary', 'curator']).default('summary'),
    maxChars: z.number().int().min(100).max(500000).default(12000),
  })
  .strict();
export type DistillRequest = z.infer<typeof distillSchema>;

/** POST /api/v1/knowledge-bases/:kbId/reindex */
export const reindexSchema = z
  .object({
    forceReindex: z.boolean().optional(),
  })
  .strict();
export type ReindexRequest = z.infer<typeof reindexSchema>;

/** POST /api/v1/ai/cost-estimate */
export const costEstimateSchema = z
  .object({
    text: z.string().trim().min(1).max(500000),
    taskType: z.enum(['distill', 'chat', 'embed']),
    model: z.string().trim().optional(),
  })
  .strict();
export type CostEstimateRequest = z.infer<typeof costEstimateSchema>;

/** POST /api/v1/knowledge-bases/:kbId/chat/sessions — 新建会话无需 body（POST /knowledge-bases/:kbId/chat/sessions 即建） */
export const chatSessionCreateSchema = z.object({}).strict();
export type ChatSessionCreateRequest = z.infer<typeof chatSessionCreateSchema>;

/** POST /api/v1/knowledge-bases/:kbId/chat/sessions — clear action 需要 sessionId */
export const chatSessionClearSchema = z
  .object({
    sessionId: z.string().trim().min(1).max(128),
    action: z.literal('clear'),
  })
  .strict();
export type ChatSessionClearRequest = z.infer<typeof chatSessionClearSchema>;
