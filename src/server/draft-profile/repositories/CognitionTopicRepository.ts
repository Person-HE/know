// src/server/draft-profile/repositories/CognitionTopicRepository.ts
import { BaseRepository, buildPaginated, toSequelizeFailure, type Paginated, type PaginationQuery } from '../../common/index';
import { CognitionTopic } from '../models/CognitionTopic';
import type { TopicStatus } from '../models/enums';

export class CognitionTopicRepository extends BaseRepository<CognitionTopic> {
  public constructor() {
    super(CognitionTopic);
  }

  public async findByIdOrNull(id: string): Promise<CognitionTopic | null> {
    return this.model.findByPk(id);
  }

  public async findPaginated(query: PaginationQuery, status?: TopicStatus): Promise<Paginated<CognitionTopic>> {
    const where = status ? { status } : { };
    const { rows, count } = await this.model.findAndCountAll({
      where,
      order: [['updated_at', 'DESC']],
      offset: (query.page - 1) * query.pageSize,
      limit: query.pageSize,
    });
    return buildPaginated(rows, count, { page: query.page, pageSize: query.pageSize });
  }

  public async createTopic(title: string): Promise<CognitionTopic> {
    try {
      return await this.model.create({
        title,
        sortOrder: '[]',
        pieceCount: 0,
        status: 'open',
        createdAt: new Date(),
        updatedAt: new Date(),
      } as never);
    } catch (err) {
      throw toSequelizeFailure(err, 'createTopic', 'CognitionTopic');
    }
  }

  public async setSortOrder(
    id: string,
    parent: { title?: string; pieceCount?: number; status?: TopicStatus },
  ): Promise<CognitionTopic> {
    const topic = await this.findByIdOrNull(id);
    if (!topic) throw toSequelizeFailure(new Error('not found'), 'setSortOrder', 'CognitionTopic');
    try {
      if (parent.title !== undefined) topic.title = parent.title;
      if (parent.pieceCount !== undefined) topic.pieceCount = parent.pieceCount;
      if (parent.status !== undefined) topic.status = parent.status;
      topic.updatedAt = new Date();
      await topic.save();
      return topic;
    } catch (err) {
      throw toSequelizeFailure(err, 'setSortOrder', 'CognitionTopic');
    }
  }
}