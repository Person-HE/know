// src/server/ai-engine/repositories/ChatMessageRepository.ts
import { QueryTypes } from 'sequelize';
import { BaseRepository, toSequelizeFailure } from '../../common/index';
import { ChatMessage } from '../models/ChatMessage';

/** 由 chat_messages 聚合出的会话行（系统无独立会话表，会话即 session_id） */
export interface ChatSessionRow {
  sessionId: string;
  messageCount: number;
  /** 首条 user 消息，用作会话标题 */
  title: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * SQLite 存的是 'YYYY-MM-DD HH:mm:ss.SSS +00:00'（空格分隔）。
 * replace(' ', 'T') 会产生 '...SSS +00:00'（T 后仍有空格），不是合法 ISO。
 * 正确做法：用正则去掉时区前的空格，或按固定格式手工解析。
 */
function toIso(raw: unknown): string {
  const s = String(raw ?? '');
  if (!s || s === 'NULL') return new Date(0).toISOString();
  // 把 'YYYY-MM-DD HH:mm:ss.SSS +HH:MM' → 'YYYY-MM-DDTHH:mm:ss.SSS+HH:MM'
  const iso = s.replace(/(\d{2}:\d{2}:\d{2}\.\d+)\s([+-]\d{2}:\d{2})$/, '$1$2');
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
}

/** 聊天消息数据访问 */
export class ChatMessageRepository extends BaseRepository<ChatMessage> {
  public constructor() {
    super(ChatMessage);
  }

  public async findBySession(kbId: string, sessionId: string): Promise<ChatMessage[]> {
    return this.model.findAll({
      where: { kbId, sessionId },
      order: [['created_at', 'ASC']],
    });
  }

  public async createMessage(msg: {
    kbId: string;
    sessionId: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    citations?: string;
    tokenUsage?: string;
  }): Promise<ChatMessage> {
    return this.model.create({
      kbId: msg.kbId,
      sessionId: msg.sessionId,
      role: msg.role,
      content: msg.content,
      citations: msg.citations ?? '[]',
      tokenUsage: msg.tokenUsage ?? '{}',
      createdAt: new Date(),
    } as never);
  }

  public async deleteBySession(kbId: string, sessionId: string): Promise<number> {
    try {
      return await this.model.destroy({ where: { kbId, sessionId } });
    } catch (err) {
      throw toSequelizeFailure(err, 'deleteBySession', 'ChatMessage');
    }
  }

  public async countBySession(kbId: string, sessionId: string): Promise<number> {
    return this.model.count({ where: { kbId, sessionId } });
  }

  /**
   * 按 session_id 聚合出会话列表（按最后活动时间倒序）。
   * 标题取该会话首条 user 消息；无 user 消息（如仅系统消息）时为 null。
   *
   * 注：直接用 MIN/MAX(created_at) + GROUP BY 在某些 SQLite 版本下返回
   * 未绑定到正确行的原始值（可能为 NULL 或 epoch），故改用两步策略：
   * 1) 先聚合出每个 session 的 min/max 时间戳；
   * 2) 再用相关子查询取首条 user 消息作为 title。
   */
  public async listSessions(
    kbId: string,
    opts: { limit: number; offset: number },
  ): Promise<{ rows: ChatSessionRow[]; total: number }> {
    const sequelize = this.model.sequelize;
    if (!sequelize) throw new Error('Sequelize instance is not initialized');

    // Step 1: 聚合每组的时间范围
    const aggRows = (await sequelize.query(
      `SELECT session_id,
              COUNT(*) AS messageCount,
              MIN(created_at) AS created_at,
              MAX(created_at) AS updated_at
         FROM chat_messages
        WHERE kb_id = :kbId
        GROUP BY session_id
        ORDER BY updated_at DESC
        LIMIT :limit OFFSET :offset`,
      {
        replacements: { kbId, limit: opts.limit, offset: opts.offset },
        type: QueryTypes.SELECT,
      },
    )) as Array<Record<string, unknown>>;

    // Step 2: 为每条记录补充 title（首条 user 消息）
    const titleQuery = `SELECT m.session_id, m.content AS title
                          FROM chat_messages m
                         WHERE m.kb_id = :kbId
                           AND m.session_id IN (:sessionIds)
                           AND m.role = 'user'
                       GROUP BY m.session_id
                         HAVING m.created_at = MIN(m.created_at)`;
    const sessionIds = (aggRows as Array<{ session_id: unknown }>).map(r => String(r.session_id));
    const titleMap = new Map<string, string>();
    if (sessionIds.length > 0) {
      const titleRows = (await sequelize.query(titleQuery, {
        replacements: { kbId, sessionIds },
        type: QueryTypes.SELECT,
      })) as Array<{ session_id: string; title: string }>;
      for (const t of titleRows) titleMap.set(t.session_id, t.title);
    }

    // Count query
    const countRows = (await sequelize.query(
      `SELECT COUNT(*) AS total
         FROM (SELECT session_id FROM chat_messages WHERE kb_id = :kbId GROUP BY session_id)`,
      { replacements: { kbId }, type: QueryTypes.SELECT },
    )) as Array<{ total: number | string }>;

    return {
      rows: aggRows.map((r) => ({
        sessionId: String(r.session_id),
        messageCount: Number(r.messageCount ?? 0),
        title: titleMap.get(String(r.session_id)) ?? null,
        createdAt: toIso(r.created_at),
        updatedAt: toIso(r.updated_at),
      })),
      total: Number(countRows[0]?.total ?? 0),
    };
  }
}
