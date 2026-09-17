// src/server/graph/dto/results.ts
/** 触发图谱生成的结果 */
export interface GenerateGraphResultDto {
  taskId: string;
  kbId: number;
  estimatedPairs: number;
}

/** 批量更新边的结果 */
export interface UpdateEdgesResultDto {
  added: number;
  deleted: number;
  updated: number;
  errors: string[];
}

/** 删除单条边的结果 */
export interface DeleteEdgeResultDto {
  deleted: boolean;
}

/** 导出图谱的结果 */
export interface ExportGraphResultDto {
  format: 'json' | 'dot' | 'csv';
  content: string;
  filename: string;
}
