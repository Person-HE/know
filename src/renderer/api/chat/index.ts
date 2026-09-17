import client from '../client';
import type { ApiResponse, ChatMessage, ChatSession, TokenUsage } from '@/types';

export interface AskRequest {
  question: string;
  /** 会话 ID：必须透传，否则后端会为每次问答生成随机 sessionId，导致消息无法按会话加载 */
  sessionId?: string;
  topK?: number;
}

export interface AskResponse {
  answer: string;
  sources: ChatMessage['sources'];
  usage?: TokenUsage;
}

export interface ChatSessionRequest {
  docIds?: string[];
}

export interface ChatSessionResponse {
  sessionId: string;
}

export interface CostEstimateRequest {
  text: string;
  model?: string;
}

/**
 * 后端 POST /api/v1/ai/cost-estimate 的真实响应形状。
 *
 * 修复前此处声明为 `{ tokens, estimatedCostUsd }`，与后端实际字段
 * （estimatedPromptTokens / estimatedCompletionTokens / estimatedTotalTokens
 * / model / costUsd）完全不匹配，导致成本确认弹窗显示
 * 「该操作将消耗约 undefined tokens」。
 */
export interface CostEstimateResponse {
  estimatedPromptTokens: number;
  estimatedCompletionTokens: number;
  estimatedTotalTokens: number;
  model: string;
  costUsd: number | null;
}

/** 后端 GET /messages 与 POST /ask 实际返回的原始引用形状 */
type RawCitation = {
  citationId?: string;
  chunkId?: string;
  docId?: string;
  text?: string;
  score?: number;
  pageNo?: number | null;
  startOffset?: number;
  endOffset?: number;
};

/** 后端原始 tokenUsage 形状（与前端 TokenUsage 一致） */
type RawTokenUsage = {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  costUsd?: number | null;
};

/** 后端 citations[] → 前端 sources[]（字段名与结构对齐） */
function toSources(citations: RawCitation[] | undefined): ChatMessage['sources'] {
  return (citations ?? []).map((c) => ({
    docId: c.docId ?? '',
    relPath: c.docId ?? '',
    chunk: c.text ?? '',
    score: typeof c.score === 'number' ? c.score : 0,
  }));
}

/** 后端 tokenUsage → 前端 TokenUsage */
function toUsage(raw: RawTokenUsage | undefined): TokenUsage | undefined {
  if (!raw) return undefined;
  return {
    promptTokens: raw.promptTokens ?? 0,
    completionTokens: raw.completionTokens ?? 0,
    totalTokens: raw.totalTokens ?? 0,
    costUsd: raw.costUsd ?? null,
  };
}

/** 后端历史消息 → 前端 ChatMessage（补齐 sources / usage） */
function toChatMessage(raw: Record<string, unknown>): ChatMessage {
  return {
    id: String(raw.id ?? `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`),
    sessionId: String(raw.sessionId ?? ''),
    role: (raw.role as ChatMessage['role']) ?? 'assistant',
    content: String(raw.content ?? ''),
    createdAt: String(raw.createdAt ?? new Date().toISOString()),
    sources: toSources(raw.citations as RawCitation[] | undefined),
    usage: toUsage(raw.tokenUsage as RawTokenUsage | undefined),
  };
}

export const chatApi = {
  ask: async (kbId: number, data: AskRequest) => {
    // 后端 askSchema 为 .strict()，拒绝未声明字段；必须剔除本地字段名 question
    const { question, ...rest } = data;
    const res = await client.post<ApiResponse<Record<string, unknown>>>(
      `/knowledge-bases/${kbId}/ask`,
      { query: question, ...rest },
    );
    const raw = res.data.data ?? {};
    const answer = String(raw.answer ?? '');
    return {
      answer,
      sources: toSources(raw.citations as RawCitation[] | undefined),
      usage: toUsage(raw.tokenUsage as RawTokenUsage | undefined),
    } satisfies AskResponse;
  },

  getHistory: async (kbId: string, sessionId: string) => {
    const res = await client.get<ApiResponse<Record<string, unknown>[]>>(
      `/knowledge-bases/${kbId}/chat/sessions/${sessionId}/messages`,
    );
    const list = res.data.data ?? [];
    return list.map(toChatMessage);
  },

  createSession: async (kbId: number, data?: ChatSessionRequest) => {
    const res = await client.post<ApiResponse<ChatSessionResponse>>(`/knowledge-bases/${kbId}/chat/sessions`, data);
    return res.data.data!;
  },

  clearSession: async (kbId: number, sessionId: string) => {
    const res = await client.post<ApiResponse<{ deleted: number }>>(
      `/knowledge-bases/${kbId}/chat/sessions`,
      { sessionId, action: 'clear' },
    );
    return res.data.data!;
  },

  costEstimate: async (data: CostEstimateRequest) => {
    const res = await client.post<ApiResponse<CostEstimateResponse>>('/ai/cost-estimate', data);
    return res.data.data!;
  },

  listSessions: async (kbId: string, opts?: { page?: number; pageSize?: number }) => {
    const params = new URLSearchParams();
    if (opts?.page) params.set('page', String(opts.page));
    if (opts?.pageSize) params.set('pageSize', String(opts.pageSize));
    const qs = params.toString();
    const res = await client.get<ApiResponse<{
      items: Array<{ id: string; kbId: string; messageCount: number; title: string | null; createdAt: string; updatedAt: string }>;
      total: number;
      page: number;
      pageSize: number;
      totalPages: number;
    }>>(`/knowledge-bases/${kbId}/chat/sessions${qs ? `?${qs}` : ''}`);
    const item = res.data.data ?? { items: [], total: 0, page: 1, pageSize: 20, totalPages: 0 };
    return {
      items: (item.items ?? []).map((r) => ({
        id: String(r.id),
        kbId: String(r.kbId),
        messageCount: Number(r.messageCount ?? 0),
        title: r.title == null ? null : String(r.title),
        createdAt: String(r.createdAt ?? new Date().toISOString()),
        updatedAt: String(r.updatedAt ?? new Date().toISOString()),
      } satisfies ChatSession)),
      total: Number(item.total ?? 0),
      page: Number(item.page ?? 1),
      pageSize: Number(item.pageSize ?? 20),
      totalPages: Number(item.totalPages ?? 0),
    };
  },
};
