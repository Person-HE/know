// src/server/graph/dto/GraphNodeDto.ts
import type { Document } from '../../kb-doc/models/Document';

/** 图谱节点传输对象 */
export interface GraphNodeDto {
  id: string;
  label: string;
  degree: number;
}

/** 从文档模型投影为图谱节点。label ≤24 字符直出，否则 first10 + '...' + last10.ext */
export function toGraphNodeDto(doc: Document, degree: number): GraphNodeDto {
  const name = doc.name;
  let label: string;
  if (name.length <= 24) {
    label = name;
  } else {
    const dotIdx = name.lastIndexOf('.');
    const ext = dotIdx > 0 ? name.slice(dotIdx) : '';
    const base = dotIdx > 0 ? name.slice(0, dotIdx) : name;
    const first10 = base.slice(0, 10);
    const last10 = base.slice(-10);
    label = `${first10}...${last10}${ext}`;
  }
  return { id: doc.id, label, degree };
}
