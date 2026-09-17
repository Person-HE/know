import client from '../client';
import type { ApiResponse, AIDraft, Paginated } from '@/types';

export interface ListDraftsParams {
  page?: number;
  pageSize?: number;
  status?: string;
  kbId?: string;
}

export interface CreateDraftRequest {
  kbId: string;
  targetDocId: string;
  instruction: string;
}

export interface DiffLine {
  type: 'add' | 'remove' | 'context';
  lineNumber: number | null;
  content: string;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface DiffStats {
  added: number;
  removed: number;
  unchanged: number;
}

/** 与后端 DiffDto 对齐（此前误用 string，导致差异页 diffText.split 崩溃） */
export interface DiffDto {
  draftId: string;
  hunks: DiffHunk[];
  stats: DiffStats;
}

export interface InlineDiff {
  oldLines: string[];
  newLines: string[];
  hunks: DiffHunk[];
}

export const draftApi = {
  list: async (params?: ListDraftsParams) => {
    const res = await client.get<ApiResponse<Paginated<AIDraft>>>('/drafts', { params });
    return res.data.data!;
  },

  get: async (draftId: string) => {
    const res = await client.get<ApiResponse<AIDraft>>(`/drafts/${draftId}`);
    return res.data.data!;
  },

  create: async (data: CreateDraftRequest) => {
    const res = await client.post<ApiResponse<AIDraft>>('/drafts', data);
    return res.data.data!;
  },

  confirm: async (draftId: string) => {
    await client.post(`/drafts/${draftId}/confirm`);
  },

  reject: async (draftId: string) => {
    await client.post(`/drafts/${draftId}/reject`);
  },

  getDiff: async (draftId: string) => {
    const res = await client.get<ApiResponse<DiffDto>>(`/drafts/${draftId}/diff`);
    return res.data.data!;
  },

  getInlineDiff: async (draftId: string, hunkIndex: number) => {
    const res = await client.get<ApiResponse<InlineDiff>>(`/drafts/${draftId}/diff/${hunkIndex}/inline`);
    return res.data.data!;
  },

  pendingCount: async () => {
    const res = await client.get<ApiResponse<{ count: number }>>('/drafts/pending-count');
    return res.data.data!;
  },
};
