/**
 * AI domain APIs: chat, distill (KB + personal), cost estimate.
 * All knowledge-base path params use number kbId.
 */
import client from './client';
import type { ApiResponse, ChatMessage, ChatSession, TokenUsage, Task } from '../types';

// ── Chat ──────────────────────────────────────────────────────────────────

export interface AskRequest {
  question: string;
  /**
   * Session ID: must be forwarded, otherwise the backend generates a random
   * sessionId per ask and history cannot be loaded by session.
   */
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

export interface ListSessionsOptions {
  page?: number;
  pageSize?: number;
}

/** Raw citation shape from backend GET /messages and POST /ask */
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

/** Backend tokenUsage shape (matches frontend TokenUsage) */
type RawTokenUsage = {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  costUsd?: number | null;
};

function toSources(citations: RawCitation[] | undefined): ChatMessage['sources'] {
  return (citations ?? []).map((c) => ({
    docId: c.docId ?? '',
    relPath: c.docId ?? '',
    chunk: c.text ?? '',
    score: typeof c.score === 'number' ? c.score : 0,
  }));
}

function toUsage(raw: RawTokenUsage | undefined): TokenUsage | undefined {
  if (!raw) return undefined;
  return {
    promptTokens: raw.promptTokens ?? 0,
    completionTokens: raw.completionTokens ?? 0,
    totalTokens: raw.totalTokens ?? 0,
    costUsd: raw.costUsd ?? null,
  };
}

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
    // Backend askSchema is .strict() — strip local field name `question` in favor of `query`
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

  /** kbId is number (was string in the legacy renderer API) */
  getHistory: async (kbId: number, sessionId: string) => {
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

  /** kbId is number (was string in the legacy renderer API) */
  listSessions: async (kbId: number, opts?: ListSessionsOptions) => {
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

// ── Cost estimate ─────────────────────────────────────────────────────────

export interface CostEstimateRequest {
  text: string;
  model?: string;
  /** 后端 costEstimateSchema 要求必填枚举；问答场景默认 chat */
  taskType?: 'distill' | 'chat' | 'embed';
}

/**
 * Actual response shape of POST /api/v1/ai/cost-estimate.
 * Fields: estimatedPromptTokens / estimatedCompletionTokens / estimatedTotalTokens
 * / model / costUsd.
 */
export interface CostEstimateResponse {
  estimatedPromptTokens: number;
  estimatedCompletionTokens: number;
  estimatedTotalTokens: number;
  model: string;
  costUsd: number | null;
}

export const costApi = {
  estimate: async (data: CostEstimateRequest) => {
    // 后端 costEstimateSchema 的 taskType 是必填枚举且为 .strict()，
    // 前端历史调用只传 text，导致 /ai/cost-estimate 恒定 400（SYSP004）。
    // 此处补默认值对齐契约，问答发送前不再产生可见错误。
    const payload = { ...data, taskType: data.taskType ?? 'chat' };
    const res = await client.post<ApiResponse<CostEstimateResponse>>('/ai/cost-estimate', payload);
    return res.data.data!;
  },
};

// ── Distill (knowledge-base scoped) ───────────────────────────────────────

export interface DistillRequest {
  docId?: string;
  folderRelPath?: string;
  maxChars?: number;
  recursive?: boolean;
}

export const distillApi = {
  startDistill: async (kbId: number, data: DistillRequest) => {
    const res = await client.post<ApiResponse<Task>>(`/knowledge-bases/${kbId}/distill`, data);
    return res.data.data!;
  },
};

// ── Personal distill ──────────────────────────────────────────────────────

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
  /** Scan whitelist source dirs, return candidate .md files */
  scan: async (sources?: string[]) => {
    const res = await client.post<ApiResponse<DistillScanResult>>('/personal-distill/scan', {
      sources: sources ?? [],
    });
    return res.data.data!;
  },

  /** Preview distill output (no disk write) */
  distill: async (body: { sources?: string[]; files?: string[] }) => {
    const res = await client.post<ApiResponse<{ markdown: string }>>('/personal-distill/distill', body);
    return res.data.data!;
  },

  /** Import into the personal knowledge base */
  importToKb: async (body: { markdown?: string; sources?: string[]; files?: string[] }) => {
    const res = await client.post<ApiResponse<DistillImportResult>>('/personal-distill/import', body);
    return res.data.data!;
  },
};
