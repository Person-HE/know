// src/server/ai-engine/controllers/AiEngineController.ts
import type { NextFunction, Request, Response } from 'express';
import { ok, ValidationError, ERROR_CODES, childLogger, getVectorDb, buildPaginated } from '../../common/index';
import type { DistillService } from '../services/DistillService';
import type { ChatService } from '../services/ChatService';
import type { ChunkService } from '../services/ChunkService';
import type { EmbeddingService } from '../services/EmbeddingService';
import type { DocumentService } from '../../kb-doc/services/DocumentService';
import type { DistillRequest, AskRequest, ChatSessionCreateRequest, ChatSessionClearRequest, ReindexRequest } from '../dto/requests';
import { chatSessionCreateSchema, chatSessionClearSchema, reindexSchema } from '../dto/requests';
import type { ChatSessionSummaryDto } from '../dto/AiEngineDto';

const log = childLogger('ai-engine:AiEngineController');

function toKbId(raw: string | undefined): number {
  const v = Number(raw);
  if (!Number.isInteger(v) || v <= 0) {
    throw new ValidationError(ERROR_CODES.SYSP004, { target: 'params', path: ['kbId'] });
  }
  return v;
}

/** AI Engine 路由 handler。严格铁律：无业务 if、无 Repository、一律 next(err)。 */
export class AiEngineController {
  public constructor(
    private readonly deps: {
      distillService: DistillService;
      chatService: ChatService;
      chunkService: ChunkService;
      embeddingService: EmbeddingService;
      docService?: DocumentService;
      getParsedText: (docId: string) => Promise<string | null>;
    },
  ) {}

  /** POST /api/v1/knowledge-bases/:kbId/distill */
  public distillationsHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const kbId = toKbId(req.params.kbId);
      const body = req.body as DistillRequest;
      const result = await this.deps.distillService.distillDocument(
        String(kbId),
        body.docId,
        {
          mode: body.mode,
          maxChars: body.maxChars,
        },
      );
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  /** POST /api/v1/knowledge-bases/:kbId/reindex — 重新分块并向量化（应用新 embedding 配置） */
  public reindexHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const kbId = toKbId(req.params.kbId);
      if (!this.deps.docService) {
        throw new ValidationError(ERROR_CODES.SYSP004, { reason: 'docService 未注入' });
      }
      const body = reindexSchema.parse(req.body) as ReindexRequest;
      const result = await this.deps.docService.listByKb(kbId, { query: {}, sort: 'filename', page: 1, pageSize: 1000, resolved: false });
      const docs = ((result as { items?: Array<{ id: string; status?: string }> }).items ?? result) as Array<{ id: string; status?: string }>;

      // 清空该 KB 旧向量，避免重复插入
      const db = getVectorDb();
      try {
        db.prepare('DELETE FROM vec_chunks WHERE kb_id = ?').run(String(kbId));
      } catch {
        /* 表可能尚不存在，首次 embed 会创建 */
      }

      let reindexed = 0;
      let skipped = 0;
      let failed = 0;
      for (const doc of docs) {
        try {
          const text = await this.deps.getParsedText(doc.id);
          if (!text || !text.trim()) {
            skipped++;
            continue;
          }
          const chunks = await this.deps.chunkService.chunkDocument(String(kbId), doc.id, text);
          await this.deps.embeddingService.embedChunks(String(kbId), chunks);
          reindexed++;
        } catch (err) {
          failed++;
          log.warn({ err, docId: doc.id, kbId }, 'reindex 文档失败');
        }
      }
      res.status(200).json(ok({ kbId, total: docs.length, reindexed, skipped, failed }, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  /** POST /api/v1/knowledge-bases/:kbId/ask */
  public askHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const kbId = toKbId(req.params.kbId);
      const body = req.body as AskRequest;
      const sessionId = body.sessionId ?? `session_${Date.now()}`;

      // Optional: rewrite query if there's history
      let query = body.query;
      if (body.sessionId) {
        try {
          query = await this.deps.chatService.rewrite(String(kbId), sessionId, body.query, {
            temperature: body.temperature,
          });
        } catch {
          // Rewrite failure is non-fatal; use original query
        }
      }

      const result = await this.deps.chatService.ask(String(kbId), sessionId, query, {
        topK: body.topK,
        temperature: body.temperature,
        maxTokens: body.maxTokens,
      });
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  /** POST /api/v1/ai/cost-estimate — static, no kbId needed */
  public costEstimateHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as { text: string; taskType: string; model?: string };
      const roughTokens = Math.ceil(body.text.length / 3);
      const result = {
        estimatedPromptTokens: roughTokens,
        estimatedCompletionTokens: Math.min(4096, roughTokens),
        estimatedTotalTokens: roughTokens + Math.min(4096, roughTokens),
        model: body.model ?? 'default',
        costUsd: null,
      };
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  /** POST /api/v1/knowledge-bases/:kbId/chat/sessions — 新建或清除会话 */
  public chatSessionHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const kbId = toKbId(req.params.kbId);
      const body = req.body as Record<string, unknown>;

      // 有 action='clear' → 清除会话
      if (body?.action === 'clear') {
        const parsed = chatSessionClearSchema.safeParse(body);
        if (!parsed.success) {
          throw new ValidationError(ERROR_CODES.AIP004, { action: body.action });
        }
        const result = await this.deps.chatService.clearSession(String(kbId), parsed.data.sessionId);
        res.status(200).json(ok(result, req.ctx.requestId));
        return;
      }

      // 无 action 或任意其他情况 → 创建新会话，直接返回
      chatSessionCreateSchema.parse(body);
      const newSessionId = `session_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      res.status(201).json(ok({ sessionId: newSessionId }, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  /** GET /api/v1/knowledge-bases/:kbId/chat/sessions — 列出会话摘要 */
  public listSessionsHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const kbId = toKbId(req.params.kbId);
      const page = req.query.page ? Math.max(1, Number(req.query.page)) : 1;
      const pageSize = req.query.pageSize ? Math.max(1, Math.min(200, Number(req.query.pageSize))) : 20;
      const result = await this.deps.chatService.listSessions(String(kbId), {
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      const dtoList: ChatSessionSummaryDto[] = result.rows;
      res.status(200).json(ok(buildPaginated(dtoList, result.total, { page, pageSize }), req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  /** GET /api/v1/knowledge-bases/:kbId/chat/sessions/:sessionId/messages */
  public getHistoryHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const kbId = toKbId(req.params.kbId);
      const { sessionId } = req.params;
      const limit = req.query.limit ? Number(req.query.limit) : undefined;
      const offset = req.query.offset ? Number(req.query.offset) : undefined;

      const messages = await this.deps.chatService.getHistory(String(kbId), sessionId, { limit, offset });
      res.status(200).json(ok(messages, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };
}
