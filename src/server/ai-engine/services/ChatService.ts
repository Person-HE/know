// src/server/ai-engine/services/ChatService.ts
import {
  BusinessError,
  ExternalFailureError,
  ERROR_CODES,
  childLogger,
  AI_TIMEOUT_MS,
} from '../../common/index';
import type { ProviderRegistry } from '../providers/ProviderRegistry';
import type { ChatMessageRepository } from '../repositories/ChatMessageRepository';
import type { RetrievalService } from './RetrievalService';
import type { ChatAnswerDto, CitationDto, ChatSessionSummaryDto } from '../dto/AiEngineDto';
import type { TokenUsage } from '../types';
import type { ChatSessionRow } from '../repositories/ChatMessageRepository';
import { PromptBuilder } from './PromptBuilder';
import { extractCitations, validateCitations } from './CitationResolver';

const log = childLogger('ai-engine:ChatService');

export interface ChatOptions {
  topK?: number;
  temperature?: number;
  maxTokens?: number;
}

/**
 * 聊天服务。RAG 流程：检索 → 构建提示词 → LLM 调用 → 持久化消息。
 */
export class ChatService {
  constructor(
    private readonly retrievalService: RetrievalService,
    private readonly providerRegistry: ProviderRegistry,
    private readonly chatMessageRepo: ChatMessageRepository,
  ) {}

  /**
   * RAG 问答
   */
  public async ask(
    kbId: string,
    sessionId: string,
    query: string,
    options?: ChatOptions,
  ): Promise<ChatAnswerDto> {
    const topK = options?.topK ?? 5;

    // 1. Retrieve relevant chunks
    const retrievalResult = await this.retrievalService.retrieve(query, kbId, { topK });

    // Separate document vs personal hits
    const documentHits = retrievalResult.hits.filter((h) => h.source === 'vec_chunks');
    const personalHits = retrievalResult.hits.filter((h) => h.source === 'vec_personal');

    // 2. Build RAG prompt
    const provider = this.providerRegistry.resolveLlm(kbId);
    const messages = PromptBuilder.buildRagPrompt(query, documentHits, personalHits, {
      model: provider.displayName,
    });

    // 3. LLM call
    const startTime = Date.now();
    const completion = await provider.complete(messages, {
      temperature: options?.temperature ?? 0.7,
      maxTokens: options?.maxTokens,
      timeoutMs: AI_TIMEOUT_MS,
    });
    const elapsedMs = Date.now() - startTime;

    // 4. Extract citations
    const allHits = [...documentHits, ...personalHits];
    const citations = extractCitations(completion.content, allHits);

    // 5. Validate citations
    const invalid = validateCitations(citations, allHits);
    if (invalid.length > 0) {
      log.warn({ invalidCitations: invalid }, 'LLM 返回无效引用');
    }

    // 6. Persist messages
    const userCitationsJson = JSON.stringify([]);
    const assistantCitationsJson = JSON.stringify(citations.map((c) => ({
      citationId: c.citationId,
      chunkId: c.chunkId,
      docId: c.docId,
      score: c.score,
    })));

    const tokenUsage: TokenUsage = {
      promptTokens: completion.usage.promptTokens,
      completionTokens: completion.usage.completionTokens,
      totalTokens: completion.usage.totalTokens,
      costUsd: null,
    };

    await this.chatMessageRepo.createMessage({
      kbId,
      sessionId,
      role: 'user',
      content: query,
      citations: userCitationsJson,
    });

    await this.chatMessageRepo.createMessage({
      kbId,
      sessionId,
      role: 'assistant',
      content: completion.content,
      citations: assistantCitationsJson,
      tokenUsage: JSON.stringify(tokenUsage),
    });

    log.info({
      kbId,
      sessionId,
      chunkHits: retrievalResult.hits.length,
      citationCount: citations.length,
      elapsedMs,
    }, 'RAG 问答完成');

    return {
      answer: completion.content,
      citations,
      sessionId,
      tokenUsage,
      elapsedMs,
    };
  }

  /**
   * 查询重写（多轮对话上下文整合）
   */
  public async rewrite(
    kbId: string,
    sessionId: string,
    query: string,
    options?: { temperature?: number },
  ): Promise<string> {
    // Get recent history
    const history = await this.chatMessageRepo.findBySession(kbId, sessionId);
    const recentHistory = history.slice(-6).map((m) => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
    }));

    if (recentHistory.length === 0) {
      return query; // No history, return as-is
    }

    const provider = this.providerRegistry.resolveLlm(kbId);
    const messages = PromptBuilder.buildRewritePrompt(recentHistory, query);

    const completion = await provider.complete(messages, {
      temperature: options?.temperature ?? 0.3,
      maxTokens: 256,
      timeoutMs: AI_TIMEOUT_MS,
    });

    const rewritten = completion.content.trim();
    log.info({ kbId, sessionId, original: query.slice(0, 50), rewritten: rewritten.slice(0, 50) }, '查询重写完成');
    return rewritten;
  }

  /**
   * 获取聊天历史
   */
  public async getHistory(
    kbId: string,
    sessionId: string,
    options?: { limit?: number; offset?: number },
  ): Promise<Array<{
    id: string;
    role: string;
    content: string;
    citations: unknown;
    tokenUsage: unknown;
    createdAt: string;
  }>> {
    const messages = await this.chatMessageRepo.findBySession(kbId, sessionId);
    const offset = options?.offset ?? 0;
    const limit = options?.limit ?? messages.length;

    return messages.slice(offset, offset + limit).map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      citations: safeJsonParse(m.citations, []),
      tokenUsage: safeJsonParse(m.tokenUsage, {}),
      createdAt: m.createdAt.toISOString(),
    }));
  }

  /**
   * 清除会话消息
   */
  public async clearSession(kbId: string, sessionId: string): Promise<{ deleted: number }> {
    const deleted = await this.chatMessageRepo.deleteBySession(kbId, sessionId);
    return { deleted };
  }

  /**
   * 列出 KB 下的所有会话摘要（按最后活动时间倒序）。
   * 每页默认 20 条；支持分页。
   */
  public async listSessions(
    kbId: string,
    opts: { limit?: number; offset?: number },
  ): Promise<{ rows: ChatSessionSummaryDto[]; total: number }> {
    const limit = opts?.limit ?? 20;
    const offset = opts?.offset ?? 0;
    const { rows, total } = await this.chatMessageRepo.listSessions(kbId, { limit, offset });
    return {
      rows: rows.map((r) => ({
        id: r.sessionId,
        kbId: String(kbId),
        messageCount: r.messageCount,
        title: r.title,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      })),
      total,
    };
  }
}

// ── 工具 ──────────────────────────────────────────────────────────────────

function safeJsonParse(text: string, fallback: unknown): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}
