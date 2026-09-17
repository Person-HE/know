// src/server/kb-doc/repositories/DocumentMetaRepository.ts
import { BaseRepository } from '../../common/index';
import { DocumentMeta } from '../models/DocumentMeta';

/** 文档元数据读写（v2.0：title/summary/keywords/tag；复合主键 doc_id+meta_key） */
export class DocumentMetaRepository extends BaseRepository<DocumentMeta> {
  public constructor() {
    super(DocumentMeta);
  }

  public async findByDocAndKey(docId: string, metaKey: string): Promise<DocumentMeta | null> {
    return this.model.findOne({ where: { docId, metaKey } });
  }

  public async upsert(entry: {
    docId: string;
    kbId: number;
    metaKey: string;
    scope: DocumentMeta['scope'];
    value?: string | null;
    filePath?: string | null;
    sortNo?: number;
  }): Promise<void> {
    const existing = await this.findByDocAndKey(entry.docId, entry.metaKey);
    const now = new Date();
    if (existing) {
      await existing.update({
        kbId: entry.kbId,
        scope: entry.scope,
        value: entry.value !== undefined ? entry.value : existing.value,
        filePath: entry.filePath !== undefined ? entry.filePath : existing.filePath,
        sortNo: entry.sortNo ?? existing.sortNo,
        updatedAt: now,
      });
      return;
    }
    await this.model.create({
      docId: entry.docId,
      kbId: entry.kbId,
      metaKey: entry.metaKey,
      scope: entry.scope,
      value: entry.value ?? null,
      filePath: entry.filePath ?? null,
      sortNo: entry.sortNo ?? 0,
      createdAt: now,
      updatedAt: now,
    });
  }
}