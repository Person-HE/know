// src/server/draft-profile/services/DraftService.ts
import fs from 'node:fs';
import path from 'node:path';
import {
  BusinessError,
  ERROR_CODES,
  ok,
  logger,
  type Paginated,
  type PaginationQuery,
  HashService,
  SafePath,
  BackupService,
  DiskGuard,
  eventBus,
  cacheService,
  type EventBus,
  CacheService,
} from '../../common/index';
import { AIDraftRepository } from '../repositories/AIDraftRepository';
import type { AIDraftCreateInput } from '../repositories/AIDraftRepository';
import { AIDraft } from '../models/AIDraft';
import { toAIDraftDto, type AIDraftDto } from '../dto/AIDraftDto';
import { DRAFT_MAX_BYTES } from '../constants/draftLimits';
import type { DraftStatus } from '../models/enums';

/** DraftService 负责草稿的创建与列表查询 */
export class DraftService {
  public constructor(
    private readonly draftRepo: AIDraftRepository,
    private readonly docService: {
      getByIdOrThrow(docId: string): Promise<{ id: string; kbId: number; relPath: string; parsedText: string | null }>;
    },
    private readonly kbService: {
      assertWritable(kbId: number): Promise<void>;
      getByIdOrThrow(kbId: number): Promise<{ id: number; name: string }>;
    },
    private readonly chatService: {
      rewriteDocument(content: string, instruction: string): Promise<string>;
    },
    private readonly hashService: HashService = new HashService(),
    private readonly safePath: typeof SafePath = SafePath,
    private readonly backupService: BackupService,
    private readonly diskGuard: DiskGuard,
    private readonly bus: EventBus = eventBus,
    private readonly cache: CacheService = cacheService,
  ) {}

  public async createDraft(
    kbId: string,
    req: { targetDocId: string; instruction: string },
  ): Promise<AIDraftDto> {
    const numericKbId = Number(kbId);
    await this.kbService.assertWritable(numericKbId);

    const doc = await this.docService.getByIdOrThrow(req.targetDocId);
    const kb = await this.kbService.getByIdOrThrow(doc.kbId);

    const kbRoot = path.join(process.env.KB_DATA_DIR ?? 'data', kb.name);
    const originalAbs = path.join(kbRoot, ...doc.relPath.split('/'));

    if (!fs.existsSync(originalAbs)) {
      throw new BusinessError(ERROR_CODES.DPB406, { path: doc.relPath });
    }

    const stat = await fs.promises.stat(originalAbs);
    if (stat.size > DRAFT_MAX_BYTES) {
      throw new BusinessError(ERROR_CODES.DPP002, { reason: `文件超过 ${DRAFT_MAX_BYTES} 字节上限` });
    }

    const originalContent = await fs.promises.readFile(originalAbs, 'utf-8');
    const originalHash = await this.hashService.hashFile(originalAbs);

    let rewrittenContent: string;
    try {
      rewrittenContent = await this.chatService.rewriteDocument(originalContent, req.instruction);
    } catch (err) {
      logger.warn({ err, targetDocId: req.targetDocId }, 'AI 改写失败');
      throw new BusinessError(ERROR_CODES.DPF003, { reason: 'AI 改写失败' });
    }

    const draftFileName = `.draft.${doc.relPath.split('/').pop() ?? 'md'}`;
    const draftDir = path.join(kbRoot, '.drafts');
    await fs.promises.mkdir(draftDir, { recursive: true });
    const draftAbs = path.join(draftDir, draftFileName);
    const draftRel = path.relative(kbRoot, draftAbs).replace(/\\/g, '/');

    await this.diskGuard.assertWritable(draftAbs, rewrittenContent.length);
    await fs.promises.writeFile(draftAbs, rewrittenContent, 'utf-8');

    const draft = await this.draftRepo.createPending({
      kbId,
      targetDocId: req.targetDocId,
      draftPath: draftRel,
      originalHash,
      originalPath: doc.relPath,
      instruction: req.instruction,
    });

    this.bus.publish('draft.created', {
      draftId: draft.id,
      kbId,
      targetDocId: req.targetDocId,
      draftPath: draftRel,
      occurredAt: new Date().toISOString(),
    });

    return toAIDraftDto(draft, true);
  }

  public async listDrafts(
    query: PaginationQuery & { status?: DraftStatus; kbId?: string },
  ): Promise<Paginated<AIDraftDto>> {
    const result = await this.draftRepo.findPaginated(query);
    const items = result.items.map((m) => {
      let targetDocExists = true;
      try {
        this.docService.getByIdOrThrow(m.targetDocId);
      } catch {
        targetDocExists = false;
      }
      return toAIDraftDto(m, targetDocExists);
    });
    return { ...result, items };
  }

  public async getByIdOrThrow(draftId: string): Promise<AIDraft> {
    const draft = await this.draftRepo.findByIdOrNull(draftId);
    if (!draft) {
      throw new BusinessError(ERROR_CODES.DPB404, { draftId });
    }
    return draft;
  }

  public async countPending(): Promise<number> {
    const cacheKey = 'draft:pending:count';
    const cached = this.cache.get<number>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
    const count = await this.draftRepo.countByStatus('pending');
    this.cache.set(cacheKey, count, 30_000);
    return count;
  }
}
