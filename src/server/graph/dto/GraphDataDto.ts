// src/server/graph/dto/GraphDataDto.ts
import type { GraphNodeDto } from './GraphNodeDto';
import type { GraphEdgeDto } from './GraphEdgeDto';

/** 图谱元数据 */
export interface GraphMetaDto {
  truncated: boolean;
  totalNodes: number;
  totalEdges: number;
  generatedAt: string;
}

/** 图谱完整数据传输对象 */
export interface GraphDataDto {
  nodes: GraphNodeDto[];
  edges: GraphEdgeDto[];
  meta: GraphMetaDto;
}
