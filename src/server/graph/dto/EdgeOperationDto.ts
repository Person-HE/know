// src/server/graph/dto/EdgeOperationDto.ts
import { z } from 'zod';
import { RELATION_TYPES, EDGE_ORIGINS, type RelationType, type EdgeOrigin } from '../models/graphEnums';

/** 添加连线操作 */
export interface AddEdgeOperation {
  op: 'add';
  sourceDocId: string;
  targetDocId: string;
  relationType: RelationType;
  relationDesc?: string;
  confidence?: number;
  origin?: EdgeOrigin;
}

/** 删除连线操作 */
export interface DeleteEdgeOperation {
  op: 'delete';
  edgeId: string;
}

/** 更新连线操作 */
export interface UpdateEdgeOperation {
  op: 'update';
  edgeId: string;
  relationType?: RelationType;
  relationDesc?: string;
  confidence?: number;
}

/** 联合类型 */
export type EdgeOperation = AddEdgeOperation | DeleteEdgeOperation | UpdateEdgeOperation;

/** Zod schemas */
const addEdgeSchema = z
  .object({
    op: z.literal('add'),
    sourceDocId: z.string().min(1),
    targetDocId: z.string().min(1),
    relationType: z.enum(RELATION_TYPES),
    relationDesc: z.string().max(1024).default(''),
    confidence: z.number().min(0).max(1).default(1),
    origin: z.enum(EDGE_ORIGINS).default('manual'),
  })
  .strict();

const deleteEdgeSchema = z
  .object({
    op: z.literal('delete'),
    edgeId: z.string().min(1),
  })
  .strict();

const updateEdgeSchema = z
  .object({
    op: z.literal('update'),
    edgeId: z.string().min(1),
    relationType: z.enum(RELATION_TYPES).optional(),
    relationDesc: z.string().max(1024).optional(),
    confidence: z.number().min(0).max(1).optional(),
  })
  .strict();

export const edgeOperationSchema = z.discriminatedUnion('op', [
  addEdgeSchema,
  deleteEdgeSchema,
  updateEdgeSchema,
]);
