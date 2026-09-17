// src/server/draft-profile/services/DraftCommitService.ts
import fs from 'node:fs';
import path from 'node:path';
import {
  BusinessError,
  ERROR_CODES,
  ExternalFailureError,
  logger,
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
import type { AIDraft } from '../models/AIDraft';
import type { ConfirmResultDto, RejectResultDto } from '../dto/AIDraftDto';
import { classifyOverwritePolicy, SIDECAR_MANUAL_MESSAGE } from '../constants/overwritePolicy';

export class DraftCommitService {
  public constructor(
    private readonly draftRepo: AIDraftRepository,
    private readonly docService: {
      getByIdOrThrow(docId: string): Promise<{ id: string; kbId: number; relPath: string }>;
    },
    private readonly kbService: {
      assertWritable(kbId: number): Promise<void>;
      getByIdOrThrow(kbId: number): Promise<{ id: number; name: string }>;
    },
    private readonly hashService: HashService = new HashService(),
    private readonly backupService: BackupService,
    private readonly safePath: typeof SafePath = SafePath,
    private readonly diskGuard: DiskGuard,
    private readonly bus: EventBus = eventBus,
    private readonly cache: CacheService = cacheService,
  ) {}

  /**
   * Saga pattern: hash check -> backup (if overwrite) -> atomic write -> rename draft -> CAS update DB -> events.
   * No DB transaction; compensation on failure.
   */
  public async confirmDraft(
    draftId: string,
    _req?: Record<string, unknown>,
  ): Promise<ConfirmResultDto> {
    const draft = await this.loadAndAssertPending(draftId);
    const numericKbId = Number(draft.kbId);
    await this.kbService.assertWritable(numericKbId);

    const kb = await this.kbService.getByIdOrThrow(numericKbId);
    const kbRoot = path.join(process.env.KB_DATA_DIR ?? 'data', kb.name);

    const originalAbs = path.join(kbRoot, ...draft.originalPath.split('/'));
    const draftAbs = path.join(kbRoot, ...draft.draftPath.split('/'));

    if (!fs.existsSync(draftAbs)) {
      throw new BusinessError(ERROR_CODES.DPB005, { draftId });
    }

    // Step 1: Hash check
    if (fs.existsSync(originalAbs)) {
      const currentHash = await this.hashService.hashFile(originalAbs);
      if (currentHash !== draft.originalHash) {
        throw new BusinessError(ERROR_CODES.DPB002, { draftId });
      }
    }

    const policy = classifyOverwritePolicy(originalAbs);
    let backupPath: string | null = null;
    let manualActionRequired = false;

    try {
      // Step 2: Backup (if overwrite policy)
      if (policy === 'overwrite' && fs.existsSync(originalAbs)) {
        const result = await this.backupService.backupBeforeOverwrite(originalAbs);
        backupPath = result.backupPath;
      }

      // Step 3: Atomic write
      if (policy === 'overwrite') {
        const draftContent = await fs.promises.readFile(draftAbs, 'utf-8');
        await this.diskGuard.assertWritable(originalAbs, draftContent.length);
        await fs.promises.writeFile(originalAbs, draftContent, 'utf-8');
      } else {
        // sidecar: keep draft as-is, mark manual action
        backupPath = draft.draftPath;
        manualActionRequired = true;
      }

      // Step 4: Rename draft file
      const archivedPath = draftAbs + '.archived';
      try {
        await fs.promises.rename(draftAbs, archivedPath);
      } catch {
        logger.warn({ draftId, draftAbs }, '草稿文件重命名失败（非致命）');
      }

      // Step 5: CAS update DB (only if still pending)
      const affected = await this.draftRepo.markConfirmed(draftId, backupPath ?? undefined, manualActionRequired);
      if (affected === 0) {
        // Compensation: restore original from backup
        if (backupPath && fs.existsSync(path.join(kbRoot, backupPath))) {
          try {
            const backupContent = await fs.promises.readFile(path.join(kbRoot, backupPath), 'utf-8');
            await fs.promises.writeFile(originalAbs, backupContent, 'utf-8');
          } catch {
            logger.error({ draftId }, '补偿还原失败');
          }
        }
        throw new BusinessError(ERROR_CODES.DPB410, { draftId });
      }

      // Step 6: Events
      this.bus.publish('draft.confirmed', {
        draftId,
        kbId: draft.kbId,
        targetDocId: draft.targetDocId,
        backupPath,
        occurredAt: new Date().toISOString(),
      });

      this.cache.invalidatePrefix('draft:pending:count');

      return {
        draftId,
        status: policy === 'sidecar' ? 'confirmed_sidecar' : 'confirmed',
        backupPath,
        manualActionRequired,
      };
    } catch (err) {
      // Compensation on unexpected failure
      if (backupPath && policy === 'overwrite') {
        try {
          const backupAbs = path.join(kbRoot, backupPath);
          if (fs.existsSync(backupAbs)) {
            const backupContent = await fs.promises.readFile(backupAbs, 'utf-8');
            await fs.promises.writeFile(originalAbs, backupContent, 'utf-8');
          }
        } catch {
          logger.error({ draftId }, '补偿还原失败');
        }
      }
      if (err instanceof BusinessError) throw err;
      throw new ExternalFailureError(ERROR_CODES.DPF002, { draftId });
    }
  }

  public async rejectDraft(
    draftId: string,
    _req?: Record<string, unknown>,
  ): Promise<RejectResultDto> {
    const draft = await this.loadAndAssertPending(draftId);

    const affected = await this.draftRepo.markRejected(draftId);
    if (affected === 0) {
      throw new BusinessError(ERROR_CODES.DPB410, { draftId });
    }

    this.bus.publish('draft.rejected', {
      draftId,
      kbId: draft.kbId,
      targetDocId: draft.targetDocId,
      occurredAt: new Date().toISOString(),
    });

    this.cache.invalidatePrefix('draft:pending:count');

    return { draftId, status: 'rejected' };
  }

  private async loadAndAssertPending(draftId: string): Promise<AIDraft> {
    const draft = await this.draftRepo.findByIdOrNull(draftId);
    if (!draft) {
      throw new BusinessError(ERROR_CODES.DPB404, { draftId });
    }
    if (draft.status !== 'pending') {
      throw new BusinessError(ERROR_CODES.DPB409, { draftId, currentStatus: draft.status });
    }
    return draft;
  }
}
