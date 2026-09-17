// src/server/ai-engine/repositories/DocumentChunkRepository.ts
import { BaseRepository, toSequelizeFailure } from '../../common/index';
import { DocumentChunk } from '../models/DocumentChunk';

/** 文档分块数据访问 */
export class DocumentChunkRepository extends BaseRepository<DocumentChunk> {
  public constructor() {
    super(DocumentChunk);
  }

  public async findByDocId(docId: string): Promise<DocumentChunk[]> {
    return this.model.findAll({
      where: { docId },
      order: [['chunk_index', 'ASC']],
    });
  }

  public async deleteByDocId(docId: string): Promise<number> {
    try {
      return await this.model.destroy({ where: { docId } });
    } catch (err) {
      throw toSequelizeFailure(err, 'deleteByDocId', 'DocumentChunk');
    }
  }

  public async deleteByKbId(kbId: string): Promise<number> {
    try {
      return await this.model.destroy({ where: { kbId } });
    } catch (err) {
      throw toSequelizeFailure(err, 'deleteByKbId', 'DocumentChunk');
    }
  }

  public async bulkCreate(chunks: Partial<DocumentChunk>[]): Promise<DocumentChunk[]> {
    try {
      return await this.model.bulkCreate(chunks as never);
    } catch (err) {
      throw toSequelizeFailure(err, 'bulkCreate', 'DocumentChunk');
    }
  }

  public async countByDocId(docId: string): Promise<number> {
    return this.model.count({ where: { docId } });
  }
}
