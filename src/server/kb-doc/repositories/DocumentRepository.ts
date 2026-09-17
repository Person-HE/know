// src/server/kb-doc/repositories/DocumentRepository.ts
import { Op, type Attributes, type FindAndCountOptions } from 'sequelize';
import { BaseRepository, toSequelizeFailure } from '../../common/index';
import { Document } from '../models/Document';
import { DocumentMeta } from '../models/DocumentMeta';
import { generateId } from '../services/kbHashUtils';
import {
  SYS_META_KEYWORDS,
  SYS_META_SUMMARY,
  SYS_META_TITLE,
  USER_META_TAG,
  type DocumentListOptions,
  type DocumentStatus,
} from '../types';

export interface DocumentListRow {
  row: Document;
  /** LEFT JOIN meta 值（resolved=true 时填充） */
  metaTitle?: string | null;
  metaSummary?: string | null;
  metaKeywords?: string | null;
  metaTags?: string | null;
}

export interface DocumentListResult {
  items: DocumentListRow[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * 文档数据访问。复杂查询以语义化方法暴露（架构 8.1）：
 * 禁止 Service 层传入裸 where 对象。
 */
export class DocumentRepository extends BaseRepository<Document> {
  public constructor(protected readonly metaModel = DocumentMeta) {
    super(Document);
  }

  public async findByKbPath(kbId: number, relPath: string): Promise<Document | null> {
    return this.model.findOne({ where: { kbId, relPath } });
  }

  public async findFilesByKb(
    kbId: number,
    limit: number,
    status?: DocumentStatus[],
  ): Promise<Document[]> {
    return this.model.findAll({
      where: {
        kbId,
        docType: 'file',
        ...(status ? { status: { [Op.in]: status } } : {}),
      },
      order: [['id', 'ASC']],
      limit,
    });
  }

  /** 取该知识库所有 status='pending' 的文件文档 id（scan 后提交解析任务用）。
      仅文件行——目录行无解析语义。按 id 升序保证解析顺序稳定、可复现。 */
  public async findPendingDocIds(kbId: number): Promise<string[]> {
    const rows = await this.model.findAll({
      where: { kbId, docType: 'file', status: 'pending' },
      attributes: ['id'],
      order: [['id', 'ASC']],
    });
    return rows.map((r) => r.id);
  }

  /** 启动自愈：把一切残留的 status='parsing' 回滚为 'pending'。
      解析状态只能作为瞬态存在——进程崩溃/重启/任务中断都可能在我们写入
      'indexed'/'failed' 之前结束，把行永久卡在 'parsing'，导致前端预览永远
      「解析中…」。返回被修复的行数。 */
  public async resetStaleParsing(): Promise<number> {
    const [affected] = await this.model.update(
      { status: 'pending' },
      { where: { status: 'parsing' } },
    );
    return affected;
  }

  /** 把单个卡在 'parsing' 的文档回滚为 'pending'（任务被暂停/取消/异常中断时收尾用）。 */
  public async resetParsingStatus(docId: string): Promise<boolean> {
    const [affected] = await this.model.update(
      { status: 'pending' },
      { where: { id: docId, status: 'parsing' } },
    );
    return affected > 0;
  }

  /** 语义化分页列表（过滤/排序在此；标题/标签过滤按 meta 交集二次查询） */
  public async listByKb(kbId: number, opts: DocumentListOptions): Promise<DocumentListResult> {
    const where = this.buildBaseWhere(kbId, opts);
    const docIdFilter = await this.resolveMetaFilters(kbId, opts);

    const findOptions: FindAndCountOptions<Attributes<Document>> = {
      where: { ...where, ...docIdFilter },
      distinct: true,
      order: this.sortOrder(opts.sort),
      offset: (opts.page - 1) * opts.pageSize,
      limit: opts.pageSize,
    };

    const { rows, count } = await this.model.findAndCountAll(findOptions);

    const items = opts.resolved ? await this.attachMeta(rows, kbId) : rows.map((row) => ({ row }));
    return { items, total: count, page: opts.page, pageSize: opts.pageSize };
  }

  /** 全量 relPath（扫描对账用） */
  public async allRelPathsByKb(kbId: number): Promise<string[]> {
    const rows = await this.model.findAll({ where: { kbId }, attributes: ['relPath'], raw: true });
    return rows.map((r) => String((r as { relPath: string }).relPath));
  }

  /** 按 kb 删除全部行（含元数据），返回文档行删除数 */
  public async deleteByKb(kbId: number, transaction?: unknown): Promise<number> {
    try {
      const opts = { where: { kbId }, transaction };
      await this.metaModel.destroy(opts as never);
      return await this.model.destroy(opts as never);
    } catch (err) {
      throw toSequelizeFailure(err, 'deleteByKb', 'Document');
    }
  }

  /** 删除文档（级联元数据），返回是否命中 */
  public async deleteByIdCascade(docId: string): Promise<boolean> {
    const row = await this.model.findByPk(docId);
    if (!row) return false;
    try {
      await this.metaModel.destroy({ where: { docId } });
      await this.model.destroy({ where: { id: docId } });
    } catch (err) {
      throw toSequelizeFailure(err, 'deleteByIdCascade', 'Document');
    }
    return true;
  }

  /** 目录前缀内全部行（目录删除用；按 relPath 深度降序便于文件先行） */
  public async findByDirPrefix(kbId: number, dirPrefix: string): Promise<Document[]> {
    return this.model.findAll({
      where: { kbId, relPath: { [Op.startsWith]: dirPrefix } },
      order: [['relPath', 'DESC']],
    });
  }

  /** 扫描入库（幂等 upsert：exists → 有变化才更新；new → 插入） */
  public async upsertFromScan(entry: {
    kbId: number;
    relPath: string;
    name: string;
    ext: string;
    docType: 'file' | 'dir';
    sizeBytes: number;
    mtimeMs: number;
    sha256?: string | null;
    status?: 'pending';
  }): Promise<void> {
    try {
      await this.model.bulkCreate(
        [
          {
            id: generateId(entry.kbId, entry.relPath),
            kbId: entry.kbId,
            relPath: entry.relPath,
            name: entry.name,
            ext: entry.ext,
            docType: entry.docType,
            sizeBytes: entry.sizeBytes,
            mtimeMs: entry.mtimeMs,
            sha256: entry.sha256 ?? (entry.docType === 'dir' ? null : ''),
            status: entry.status ?? (entry.docType === 'dir' ? 'indexed' : 'pending'),
            metadata: {} as never,
          },
        ],
        {
          updateOnDuplicate: ['relPath', 'name', 'ext', 'sizeBytes', 'mtimeMs', 'sha256', 'status', 'updatedAt'],
        },
      );
    } catch (err) {
      throw toSequelizeFailure(err, 'upsertFromScan', 'Document');
    }
  }

  /** 按 kb 全部行（文件树构建用） */
  public async findAllByKb(kbId: number): Promise<Document[]> {
    return this.model.findAll({ where: { kbId } });
  }

  /** 批量取元数据（resolved 详情/列表用） */
  public async findMetasByDocIds(docIds: string[]): Promise<DocumentMeta[]> {
    if (docIds.length === 0) return [];
    return this.metaModel.findAll({ where: { docId: { [Op.in]: docIds } } });
  }

  private buildBaseWhere(
    kbId: number,
    opts: DocumentListOptions,
  ): Record<string, unknown> {
    const q = opts.query;
    const where: Record<string, unknown> = { kbId };
    const dirPrefix = normalizeDirPrefix(q.dir);
    if (dirPrefix !== null) {
      where.relPath = { [Op.startsWith]: dirPrefix };
    }
    if (q.ext && q.ext.length > 0) {
      where.ext = { [Op.in]: q.ext };
    }
    if (q.status && q.status.length > 0) {
      where.status = { [Op.in]: q.status };
    } else {
      where.docType = 'file';
    }
    if (q.changedFrom || q.changedUntil) {
      const range: Record<PropertyKey, unknown> = {};
      if (q.changedFrom) range[Op.gte] = mtimeOfDate(q.changedFrom);
      if (q.changedUntil) range[Op.lte] = mtimeOfDate(q.changedUntil) + 86_400_000 - 1;
      where.mtimeMs = range;
    }
    if (q.createdFrom || q.createdUntil) {
      const range: Record<PropertyKey, unknown> = {};
      if (q.createdFrom) range[Op.gte] = new Date(`${q.createdFrom}T00:00:00.000Z`);
      if (q.createdUntil) range[Op.lte] = new Date(`${q.createdUntil}T23:59:59.999Z`);
      where.createdAt = range;
    }
    return where;
  }

  /**
   * 标题/标签过滤：与 meta 表交集。
   * 标题语义：meta(title).value 命中 **或** name 命中（meta 优先展示，文件名兜底检索）。
   */
  private async resolveMetaFilters(
    kbId: number,
    opts: DocumentListOptions,
  ): Promise<{ id?: { [Op.in]: string[] } }> {
    const q = opts.query;
    if (!q.title && !q.tag) return {};
    const idSet = new Set<string>();

    if (q.title) {
      const like = `%${escapeLike(q.title)}%`;
      const metaHits = await this.metaModel.findAll({
        where: { kbId, metaKey: SYS_META_TITLE, value: { [Op.like]: like } },
        attributes: ['docId'],
        raw: true,
      });
      for (const r of metaHits) idSet.add(String((r as { docId: string }).docId));
      const nameHits = await this.model.findAll({
        where: { kbId, name: { [Op.like]: like } },
        attributes: ['id'],
        raw: true,
      });
      for (const r of nameHits) idSet.add(String((r as { id: string }).id));
    }

    if (q.tag) {
      const tagHits = await this.metaModel.findAll({
        where: { kbId, metaKey: USER_META_TAG, value: { [Op.like]: `%${escapeLike(q.tag)}%` } },
        attributes: ['docId'],
        raw: true,
      });
      const tagIds = new Set<string>(tagHits.map((r) => String((r as { docId: string }).docId)));
      if (q.title) {
        // 两者都设：交集
        for (const id of [...idSet]) {
          if (!tagIds.has(id)) idSet.delete(id);
        }
      } else {
        for (const id of tagIds) idSet.add(id);
      }
    }

    return idSet.size > 0 ? { id: { [Op.in]: [...idSet] } } : { id: { [Op.in]: ['__none__'] } };
  }

  private async attachMeta(rows: Document[], kbId: number): Promise<DocumentListRow[]> {
    if (rows.length === 0) return [];
    const metas = await this.findMetasByDocIds(rows.map((r) => r.id));
    const byDoc = new Map<string, DocumentMeta[]>();
    for (const m of metas) {
      const arr = byDoc.get(m.docId) ?? [];
      arr.push(m);
      byDoc.set(m.docId, arr);
    }
    void kbId;
    return rows.map((row) => {
      const list = byDoc.get(row.id) ?? [];
      const find = (key: string): string | null => list.find((m) => m.metaKey === key)?.value ?? null;
      return {
        row,
        metaTitle: find(SYS_META_TITLE),
        metaSummary: find(SYS_META_SUMMARY),
        metaKeywords: find(SYS_META_KEYWORDS),
        metaTags: find(USER_META_TAG),
      };
    });
  }

  private sortOrder(sort: string): Array<[string, string]> {
    switch (sort) {
      case 'changed':
        return [['mtimeMs', 'DESC']];
      case 'created':
        return [['createdAt', 'DESC']];
      default:
        // filename：大小写不敏感（BINARY collation 下 LOWER 排序）
        return [['name', 'ASC']];
    }
  }
}

/** 'dir' 查询 → 前缀；空/根 → null（不过滤） */
export function normalizeDirPrefix(dir: string | undefined): string | null {
  if (!dir || dir === '/' || dir === '') return null;
  const d = dir.replace(/^\/+/, '').replace(/\/+$/, '');
  return d ? `${d}/` : null;
}

function mtimeOfDate(isoDate: string): number {
  return new Date(`${isoDate}T00:00:00.000Z`).getTime();
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}