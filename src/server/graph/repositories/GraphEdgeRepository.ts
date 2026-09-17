// src/server/graph/repositories/GraphEdgeRepository.ts
import { Op, type WhereOptions, type Attributes, type Transaction } from 'sequelize';
import { BaseRepository, toSequelizeFailure } from '../../common/index';
import { GraphEdge } from '../models/GraphEdge';
import type { RelationType } from '../models/graphEnums';

/** 图谱连线数据访问。语义化方法暴露，Service 层禁裸 SQL。 */
export class GraphEdgeRepository extends BaseRepository<GraphEdge> {
  public constructor() {
    super(GraphEdge);
  }

  /** 按知识库查全部连线 */
  public async findByKb(kbId: number, options?: { transaction?: Transaction }): Promise<GraphEdge[]> {
    try {
      return await this.model.findAll({
        where: { kbId },
        order: [['created_at', 'ASC']],
        ...options,
      });
    } catch (err) {
      throw toSequelizeFailure(err, 'findByKb', 'GraphEdge');
    }
  }

  /** 按知识库 + 最小置信度过滤连线 */
  public async findByKbFiltered(
    kbId: number,
    minConfidence: number,
    options?: { transaction?: Transaction },
  ): Promise<GraphEdge[]> {
    try {
      return await this.model.findAll({
        where: {
          kbId,
          confidence: { [Op.gte]: minConfidence },
        },
        order: [['created_at', 'ASC']],
        ...options,
      });
    } catch (err) {
      throw toSequelizeFailure(err, 'findByKbFiltered', 'GraphEdge');
    }
  }

  /** 按主键查，不存在返回 null */
  public async findByIdOrNull(edgeId: string): Promise<GraphEdge | null> {
    try {
      return await this.model.findByPk(edgeId);
    } catch (err) {
      throw toSequelizeFailure(err, 'findByIdOrNull', 'GraphEdge');
    }
  }

  /** 三元组唯一性校验 */
  public async existsByTriplet(
    sourceDocId: string,
    targetDocId: string,
    relationType: RelationType,
  ): Promise<boolean> {
    try {
      const count = await this.model.count({
        where: { sourceDocId, targetDocId, relationType },
      });
      return count > 0;
    } catch (err) {
      throw toSequelizeFailure(err, 'existsByTriplet', 'GraphEdge');
    }
  }

  /** 三元组唯一性校验（排除指定边） */
  public async existsByTripletExcluding(
    sourceDocId: string,
    targetDocId: string,
    relationType: RelationType,
    excludeId: string,
  ): Promise<boolean> {
    try {
      const count = await this.model.count({
        where: {
          sourceDocId,
          targetDocId,
          relationType,
          id: { [Op.ne]: excludeId },
        } as unknown as WhereOptions<Attributes<GraphEdge>>,
      });
      return count > 0;
    } catch (err) {
      throw toSequelizeFailure(err, 'existsByTripletExcluding', 'GraphEdge');
    }
  }

  /** 删除文档相关的所有边（source 或 target），可选限定 kbId */
  public async deleteByDoc(docId: string, kbId?: number): Promise<number> {
    try {
      const where: Record<string, unknown> = {
        [Op.or]: [{ sourceDocId: docId }, { targetDocId: docId }],
      };
      if (kbId !== undefined) {
        where.kbId = kbId;
      }
      return await this.model.destroy({ where });
    } catch (err) {
      throw toSequelizeFailure(err, 'deleteByDoc', 'GraphEdge');
    }
  }

  /** 删除知识库下全部边 */
  public async deleteByKb(kbId: number): Promise<number> {
    try {
      return await this.model.destroy({ where: { kbId } });
    } catch (err) {
      throw toSequelizeFailure(err, 'deleteByKb', 'GraphEdge');
    }
  }

  /** 批量创建连线 */
  public async bulkCreate(
    edges: Array<Partial<GraphEdge>>,
  ): Promise<GraphEdge[]> {
    try {
      return await this.model.bulkCreate(edges as never, { validate: true });
    } catch (err) {
      throw toSequelizeFailure(err, 'bulkCreate', 'GraphEdge');
    }
  }

  /** 统计知识库边数 */
  public async countByKb(kbId: number): Promise<number> {
    try {
      return await this.model.count({ where: { kbId } });
    } catch (err) {
      throw toSequelizeFailure(err, 'countByKb', 'GraphEdge');
    }
  }

  /** 去重 source_doc_id 列表（图数据节点构建用） */
  public async findSourceDocIds(kbId: number): Promise<string[]> {
    try {
      const rows = await this.model.findAll({
        where: { kbId },
        attributes: ['sourceDocId'],
        group: ['source_doc_id'],
        raw: true,
      });
      return rows.map((r) => String((r as unknown as { source_doc_id: string }).source_doc_id));
    } catch (err) {
      throw toSequelizeFailure(err, 'findSourceDocIds', 'GraphEdge');
    }
  }
}
