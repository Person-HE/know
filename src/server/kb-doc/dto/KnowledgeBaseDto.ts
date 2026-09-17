// src/server/kb-doc/dto/KnowledgeBaseDto.ts
import type { KnowledgeBase } from '../models/KnowledgeBase';
import { toIsoString } from '../../common/utils/date';

/** 知识库对外传输对象（v2.0：不暴露任何文件系统绝对路径） */
export interface KnowledgeBaseDto {
  id: number;
  /** 库名 = 概念根路径 */
  name: string;
  description: string | null;
  isReadonly: boolean;
  /** 文档数缓存（写时重算） */
  docCount: number;
  /** 全部文件字节数合计（实时 SUM） */
  totalSizeBytes: number;
  createdAt: string;
  updatedAt: string;
}

export function toKnowledgeBaseDto(m: KnowledgeBase, totalSizeBytes = 0): KnowledgeBaseDto {
  return {
    id: m.id,
    name: m.name,
    description: m.description,
    isReadonly: m.isReadonly,
    docCount: m.docCount,
    totalSizeBytes,
    createdAt: toIsoString(m.createdAt) ?? '',
    updatedAt: toIsoString(m.updatedAt) ?? '',
  };
}