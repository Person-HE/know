// src/server/kb-doc/services/KnowledgeBaseService.ts
import fs from 'node:fs';
import path from 'node:path';
import {
  AuthorizationError,
  BusinessError,
  ExternalFailureError,
  ERROR_CODES,
  EventBus,
  eventBus,
  cacheService,
  getSequelize,
  READONLY_CACHE_TTL_MS,
  KB_DATA_DIR,
  logger,
  type KbReadonlyState,
} from '../../common/index';
import { KnowledgeBase } from '../models/KnowledgeBase';
import { KnowledgeBaseRepository } from '../repositories/KnowledgeBaseRepository';
import { DocumentRepository } from '../repositories/DocumentRepository';
import {
  toKnowledgeBaseDto,
  type KnowledgeBaseDto,
} from '../dto/KnowledgeBaseDto';
import {
  currentKbVersion,
  deletedDirName,
  isDeletedDirName,
  kbRootDir,
  KB_META_FILENAME,
} from '../constants/knowledgeBase';

export interface CreateKbInput {
  name: string;
  description?: string | null;
}

export interface UpdateKbInput {
  name?: string;
  description?: string | null;
}

/** 知识库服务（v2.0：应用托管目录；实现并注册 IKbReadonlyResolver） */
export class KnowledgeBaseService {
  private readonly repo: KnowledgeBaseRepository;
  private readonly docRepo: DocumentRepository;

  public constructor(
    repo: KnowledgeBaseRepository = new KnowledgeBaseRepository(),
    docRepo: DocumentRepository = new DocumentRepository(),
    private readonly bus: EventBus = eventBus,
    private readonly dataDir: string = KB_DATA_DIR,
  ) {
    this.repo = repo;
    this.docRepo = docRepo;
  }

  // ── create ────────────────────────────────────────────────────────────────
  public async create(input: CreateKbInput): Promise<KnowledgeBaseDto> {
    const name = input.name.trim();
    if (await this.repo.findByName(name)) {
      throw new BusinessError(ERROR_CODES.KBB008, { name });
    }
    const root = kbRootDir(name);
    if (fs.existsSync(root)) {
      throw new BusinessError(ERROR_CODES.KBB008, { path: name });
    }
    try {
      fs.mkdirSync(root, { recursive: true });
    } catch (err) {
      logger.warn({ err, name, root }, '创建知识库目录失败');
      throw new ExternalFailureError(ERROR_CODES.SYSF003, { operation: 'mkdir', entity: name });
    }
    try {
      fs.writeFileSync(
        path.join(root, KB_META_FILENAME),
        JSON.stringify({ version: currentKbVersion(), createdAt: new Date().toISOString() }, null, 2),
        'utf8',
      );
    } catch (err) {
      logger.warn({ err, name, root }, '写入知识库元数据失败');
      throw new ExternalFailureError(ERROR_CODES.SYSF003, { operation: 'writeFile', entity: name });
    }
    try {
      const kb = await this.repo.create({ name, description: input.description ?? null });
      return toKnowledgeBaseDto(kb);
    } catch (err) {
      // 目录已创建而落库失败 → 尽力回滚目录
      try {
        fs.rmdirSync(root);
      } catch {
        /* 忽略回滚失败 */
      }
      throw err;
    }
  }

  // ── getOrCreateByName（个人经验蒸馏等固定落点 KB 的解析） ───────────────
  /** 按名称查找；不存在则创建。用于「个人知识库」这类语义固定、由系统管理的 KB。 */
  public async getOrCreateByName(name: string): Promise<KnowledgeBase> {
    const trimmed = name.trim();
    const existing = await this.repo.findByName(trimmed);
    if (existing) return existing;
    const dto = await this.create({ name: trimmed });
    return this.getByIdOrThrow(dto.id);
  }

  // ── list ──────────────────────────────────────────────────────────────────
  public async list(): Promise<KnowledgeBaseDto[]> {
    const kbs = await this.repo.findAllOrderByCreatedAsc();
    const out: KnowledgeBaseDto[] = [];
    for (const kb of kbs) {
      const total = await this.repo.totalSizeBytes(kb.id);
      out.push(toKnowledgeBaseDto(kb, total));
    }
    return out;
  }

  // ── getByIdOrThrow（暴露） ────────────────────────────────────────────────
  public async getByIdOrThrow(kbId: number): Promise<KnowledgeBase> {
    const kb = await this.repo.findById(String(kbId));
    if (!kb) throw new BusinessError(ERROR_CODES.KBB404, { kbId });
    return kb;
  }

  public async getDtoByIdOrThrow(kbId: number): Promise<KnowledgeBaseDto> {
    const kb = await this.getByIdOrThrow(kbId);
    const total = await this.repo.totalSizeBytes(kbId);
    return toKnowledgeBaseDto(kb, total);
  }

  // ── update ────────────────────────────────────────────────────────────────
  public async update(kbId: number, patch: UpdateKbInput): Promise<KnowledgeBaseDto> {
    const kb = await this.getByIdOrThrow(kbId);
    const nextName = patch.name?.trim();
    if (nextName !== undefined && nextName !== kb.name) {
      const dup = await this.repo.findByName(nextName);
      if (dup && dup.id !== kbId) {
        throw new BusinessError(ERROR_CODES.KBB008, { name: nextName });
      }
    }
    await kb.update({
      name: nextName ?? kb.name,
      description: patch.description !== undefined ? patch.description : kb.description,
    });
    // 改名：fs 目录跟随（先库后 fs；fs 失败回滚库行）
    if (nextName !== undefined && nextName !== kb.name) {
      const oldRoot = kbRootDir(kb.name);
      const newRoot = kbRootDir(nextName);
      try {
        fs.renameSync(oldRoot, newRoot);
      } catch (err) {
        await kb.update({ name: kb.name });
        logger.warn({ err, oldRoot, newRoot }, '知识库改名目录移动失败，已回滚');
        throw new ExternalFailureError(ERROR_CODES.SYSF003, { operation: 'rename', entity: nextName });
      }
    }
    const fresh = await this.getByIdOrThrow(kbId);
    const total = await this.repo.totalSizeBytes(kbId);
    return toKnowledgeBaseDto(fresh, total);
  }

  // ── delete ────────────────────────────────────────────────────────────────
  public async delete(kbId: number): Promise<{ deleted: true; removedDocuments: number }> {
    const kb = await this.getByIdOrThrow(kbId);
    const root = kbRootDir(kb.name);
    const tombstone = deletedDirName(kb.name, Date.now());
    // 1) fs 先行：重命名（失败不删库行）
    if (fs.existsSync(root)) {
      try {
        fs.renameSync(root, path.join(this.dataDir, tombstone));
      } catch (err) {
        logger.warn({ err, root }, '删除知识库目录重命名失败');
        throw new ExternalFailureError(ERROR_CODES.SYSF003, { operation: 'rename', entity: kb.name });
      }
    }
    // 2) DB 事务：文档行 → 元数据 → 库行
    const removed = await getSequelize().transaction(async (t) => {
      const docs = await this.docRepo.findAll({ where: { kbId } as never, transaction: t });
      await this.docRepo.deleteByKb(kbId, t);
      await this.repo.delete({ where: { id: kbId }, transaction: t });
      return docs.length;
    });
    return { deleted: true, removedDocuments: removed };
  }

  // ── setReadonly ───────────────────────────────────────────────────────────
  public async setReadonly(kbId: number, isReadonly: boolean): Promise<KnowledgeBaseDto> {
    const kb = await this.getByIdOrThrow(kbId);
    if (kb.isReadonly !== isReadonly) {
      await kb.update({ isReadonly });
    }
    cacheService.invalidatePrefix(`kb:readonly:${kbId}`);
    this.bus.publish('kb.readonly.changed', {
      kbId: String(kbId),
      isReadonly,
      occurredAt: new Date().toISOString(),
    });
    const total = await this.repo.totalSizeBytes(kbId);
    return toKnowledgeBaseDto(kb, total);
  }

  // ── assertWritable（暴露） ────────────────────────────────────────────────
  public async assertWritable(kbId: number): Promise<void> {
    const state = await this.getReadonlyState(kbId);
    if (!state.exists) throw new BusinessError(ERROR_CODES.KBB404, { kbId });
    if (state.isReadonly) {
      throw new AuthorizationError(ERROR_CODES.KBA001, { kbId });
    }
  }

  // ── getReadonlyState（暴露，实现 IKbReadonlyResolver） ────────────────────
  public async getReadonlyState(kbId: number): Promise<KbReadonlyState> {
    const cacheKey = `kb:readonly:${kbId}`;
    const cached = cacheService.get<boolean>(cacheKey);
    if (cached !== undefined) {
      return { exists: true, isReadonly: cached };
    }
    const kb = await this.repo.findById(String(kbId));
    if (!kb) return { exists: false, isReadonly: false };
    cacheService.set(cacheKey, kb.isReadonly, READONLY_CACHE_TTL_MS);
    return { exists: true, isReadonly: kb.isReadonly };
  }

  /** 写时重算 doc_count（重算而非累加，抗并发） */
  public async refreshDocCount(kbId: number): Promise<number> {
    await this.getByIdOrThrow(kbId);
    return this.repo.refreshDocCount(kbId);
  }

  /** 已知目录名 → 已删除 tombstone 目录（restore 支撑） */
  public listDeletedDirs(): string[] {
    try {
      return fs
        .readdirSync(this.dataDir)
        .filter((d) => isDeletedDirName(d))
        .sort()
        .reverse();
    } catch {
      return [];
    }
  }
}