// src/renderer/api/personalDistill.ts
import client from './client';
import type { ApiResponse } from '@/types';

export interface DistillSourceStatus {
  name: string;
  home: string;
  exists: boolean;
}

export interface DistillSourceFile {
  source: string;
  absPath: string;
  relPath: string;
  title: string;
  sizeBytes: number;
  preview: string;
}

export interface DistillScanResult {
  sources: DistillSourceStatus[];
  files: DistillSourceFile[];
}

export interface DistillImportResult {
  kbId: number;
  docId: string;
  title: string;
  charCount: number;
}

export const personalDistillApi = {
  /** 扫描白名单来源目录，返回候选 .md 文件 */
  scan: async (sources?: string[]) => {
    const res = await client.post<ApiResponse<DistillScanResult>>('/personal-distill/scan', {
      sources: sources ?? [],
    });
    return res.data.data!;
  },

  /** 预览蒸馏结果（不落盘） */
  distill: async (body: { sources?: string[]; files?: string[] }) => {
    const res = await client.post<ApiResponse<{ markdown: string }>>('/personal-distill/distill', body);
    return res.data.data!;
  },

  /** 沉淀进「个人知识库」KB */
  importToKb: async (body: { markdown?: string; sources?: string[]; files?: string[] }) => {
    const res = await client.post<ApiResponse<DistillImportResult>>('/personal-distill/import', body);
    return res.data.data!;
  },
};
