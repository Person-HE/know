// src/server/draft-profile/repositories/CognitionLogRepository.ts
import type { FindAndCountOptions } from 'sequelize';
import { BaseRepository, toSequelizeFailure, buildPaginated, type Paginated, type PaginationQuery } from '../../common/index';
import { CognitionLog } from '../models/CognitionLog';
import type { CognitionCategory, CognitionDomain, CognitionSource } from '../models/enums';

export interface CognitionLogCreateInput {
  content: string;
  aiExtra?: string;
  followUpTranscript?: string;
  vectorId?: string | null;
  source?: CognitionSource;
  category?: CognitionCategory;
  domain?: CognitionDomain;
  topicId?: string | null;
  confirmedAt?: Date | null;
}

/** 覆盖矩阵聚合行（已确认认知按 category×domain 计数） */
export interface CoverageCountRow {
  category: string;
  domain: string;
  count: number;
}

export class CognitionLogRepository extends BaseRepository<CognitionLog> {
  public constructor() {
    super(CognitionLog);
  }

  public async findByIdOrNull(id: string): Promise<CognitionLog | null> {
    return this.model.findByPk(id);
  }

  /** 批量取认知（主题收拢时取碎片） */
  public async findAllByIds(ids: string[]): Promise<CognitionLog[]> {
    if (ids.length === 0) return [];
    return this.findAll({ where: { id: ids } });
  }

  public async findPaginated(query: PaginationQuery): Promise<Paginated<CognitionLog>> {
    const findOptions: FindAndCountOptions = {
      order: [['created_at', 'DESC']],
      offset: (query.page - 1) * query.pageSize,
      limit: query.pageSize,
    };

    const { rows, count } = await this.model.findAndCountAll(findOptions);
    return buildPaginated(rows, count, { page: query.page, pageSize: query.pageSize });
  }

  public async createLog(data: CognitionLogCreateInput): Promise<CognitionLog> {
    try {
      return await this.model.create({
        content: data.content,
        aiExtra: data.aiExtra ?? '{}',
        followUpRounds: 0,
        followUpTranscript: data.followUpTranscript ?? '[]',
        vectorId: data.vectorId ?? null,
        source: data.source ?? 'manual',
        category: data.category ?? 'viewpoint',
        domain: data.domain ?? 'self',
        topicId: data.topicId ?? null,
        confirmedAt: data.confirmedAt ?? null,
      } as never);
    } catch (err) {
      throw toSequelizeFailure(err, 'createLog', 'CognitionLog');
    }
  }

  /** 确认入库：置 confirmed_at 并回填向量 id */
  public async confirmLog(id: string, vectorId: string | null): Promise<number> {
    const [affected] = await this.model.update(
      { confirmedAt: new Date(), vectorId },
      { where: { id } },
    );
    return affected;
  }

  /** 归入主题册 */
  public async setTopic(id: string, topicId: string | null): Promise<number> {
    const [affected] = await this.model.update({ topicId }, { where: { id } });
    return affected;
  }

  /** 统计已确认认知按 category×domain 的条数（覆盖矩阵重建源） */
  public async countConfirmedByCoverage(): Promise<CoverageCountRow[]> {
    const [rows] = await this.model.sequelize!.query(
      'SELECT category, domain, COUNT(*) AS count FROM cognition_logs WHERE confirmed_at IS NOT NULL GROUP BY category, domain',
    );
    return (rows as Array<{ category: string; domain: string; count: number }>).map((r) => ({
      category: r.category,
      domain: r.domain,
      count: Number(r.count) || 0,
    }));
  }

  public async updateFollowUp(
    id: string,
    transcript: string,
    rounds: number,
  ): Promise<number> {
    const [affected] = await this.model.update(
      {
        followUpTranscript: transcript,
        followUpRounds: rounds,
      },
      { where: { id } },
    );
    return affected;
  }

  public async updateVectorId(id: string, vectorId: string): Promise<number> {
    const [affected] = await this.model.update(
      { vectorId },
      { where: { id } },
    );
    return affected;
  }
}
