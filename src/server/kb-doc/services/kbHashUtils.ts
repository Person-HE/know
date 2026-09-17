// src/server/kb-doc/services/kbHashUtils.ts
import { createHash, randomUUID } from 'node:crypto';

/** 文档 ID：基于 (kbId, relPath) 的确定性 ID（跨扫描稳定，幂等键友好） */
export function generateId(kbId: number, relPath: string): string {
  return 'd_' + createHash('sha256').update(`${kbId}/${relPath}`).digest('hex').slice(0, 40);
}

/** 兼容别名：文档 ID 生成 */
export const generateDocumentId = generateId;

/** 导入批次 ID */
export function generateBatchId(): string {
  return 'b_' + randomUUID().replaceAll('-', '');
}