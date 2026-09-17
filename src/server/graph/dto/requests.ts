// src/server/graph/dto/requests.ts
import { z } from 'zod';
import { RELATION_TYPES, EDGE_ORIGINS } from '../models/graphEnums';
import { edgeOperationSchema } from './EdgeOperationDto';

/** POST /api/v1/knowledge-bases/:kbId/graph —— 触发图谱生成 */
export const generateGraphSchema = z
  .object({
    fullRebuild: z.boolean().default(false),
    topM: z.number().int().min(1).max(500).default(50),
    simThreshold: z.number().min(0).max(1).default(0.3),
    minConfidence: z.number().min(0).max(1).default(0.5),
  })
  .strict();
export type GenerateGraphRequest = z.infer<typeof generateGraphSchema>;

/** PATCH /api/v1/knowledge-bases/:kbId/graph/edges */
export const updateEdgesSchema = z
  .object({
    operations: z.array(edgeOperationSchema).min(1).max(100),
  })
  .strict();
export type UpdateEdgesRequest = z.infer<typeof updateEdgesSchema>;

/** GET /api/v1/knowledge-bases/:kbId/graph/export */
export const exportGraphSchema = z
  .object({
    format: z.enum(['json', 'dot', 'csv']).default('json'),
    minConfidence: z.number().min(0).max(1).default(0),
  })
  .strict();
export type ExportGraphRequest = z.infer<typeof exportGraphSchema>;

/** GET /api/v1/knowledge-bases/:kbId/graph */
export const getGraphDataSchema = z
  .object({
    minConfidence: z.coerce.number().min(0).max(1).default(0),
  })
  .strict();
export type GetGraphDataRequest = z.infer<typeof getGraphDataSchema>;

/** params.kbId */
export const kbIdParamSchema = z.object({
  kbId: z.string().regex(/^\d+$/, 'kbId must be numeric integer'),
});

/** params.edgeId */
export const edgeIdParamSchema = z.object({
  edgeId: z.string().min(1),
});
