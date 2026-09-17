// src/server/kb-doc/repositories/KnowledgeBaseRepository.ts
import { BaseRepository, getSequelize } from '../../common/index';
import { KnowledgeBase } from '../models/KnowledgeBase';

/** 知识库数据访问。全部落库走语义化方法，Service 层禁裸 SQL。 */
export class KnowledgeBaseRepository extends BaseRepository<KnowledgeBase> {
  public constructor() {
    super(KnowledgeBase);
  }

  public async findByName(name: string): Promise<KnowledgeBase | null> {
    return this.model.findOne({ where: { name } });
  }

  public async findAllOrderByCreatedAsc(): Promise<KnowledgeBase[]> {
    return this.model.findAll({ order: [['created_at', 'ASC']] });
  }

  /** 写时重算 doc_count（COUNT(*) 非累加，抗并发） */
  public async refreshDocCount(kbId: number): Promise<number> {
    const [[row]] = (await getSequelize().query(
      `SELECT COUNT(*) AS n FROM document WHERE kb_id = $kbId AND doc_type = 'file'`,
      { bind: { kbId } },
    )) as [[{ n: number }], unknown];
    const n = Number(row.n);
    await this.model.update({ docCount: n }, { where: { id: kbId } });
    return n;
  }

  /** 库级全部文件字节数（SUM） */
  public async totalSizeBytes(kbId: number): Promise<number> {
    const [[row]] = (await getSequelize().query(
      `SELECT COALESCE(SUM(size_bytes), 0) AS s FROM document WHERE kb_id = $kbId AND doc_type = 'file'`,
      { bind: { kbId } },
    )) as [[{ s: number }], unknown];
    return Number(row.s);
  }
}