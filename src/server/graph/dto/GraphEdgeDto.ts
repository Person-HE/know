// src/server/graph/dto/GraphEdgeDto.ts
import type { GraphEdge } from '../models/GraphEdge';

/** 图谱连线传输对象 */
export interface GraphEdgeDto {
  id: string;
  source: string;
  target: string;
  relationType: string;
  relationDesc: string;
  confidence: number;
  origin: string;
  isDirected: boolean;
  sourceTaskId: string | null;
  createdAt: string;
}

/** 从模型投影。confidence 截断至 4 位小数 */
export function toGraphEdgeDto(model: GraphEdge): GraphEdgeDto {
  return {
    id: model.id,
    source: model.sourceDocId,
    target: model.targetDocId,
    relationType: model.relationType,
    relationDesc: model.relationDesc ?? '',
    confidence: Math.round(model.confidence * 10000) / 10000,
    origin: model.origin,
    isDirected: model.isDirected === 1,
    sourceTaskId: model.sourceTaskId ?? null,
    createdAt: model.createdAt.toISOString(),
  };
}
