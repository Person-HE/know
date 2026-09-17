// src/server/draft-profile/repositories/AIDraftRepository.ts
import { Op, type FindAndCountOptions } from 'sequelize';
import { BaseRepository, toSequelizeFailure, buildPaginated, type Paginated, type PaginationQuery } from '../../common/index';
import { AIDraft } from '../models/AIDraft';
import type { DraftStatus } from '../models/enums';

export interface AIDraftCreateInput {
  kbId: string;
  targetDocId: string;
  draftPath: string;
  draftFormat?: string;
  originalHash: string;
  originalPath: string;
  instruction: string;
}

export class AIDraftRepository extends BaseRepository<AIDraft> {
  public constructor() {
    super(AIDraft);
  }

  public async findByIdOrNull(id: string): Promise<AIDraft | null> {
    return this.model.findByPk(id);
  }

  public async findPaginated(query: PaginationQuery & { status?: DraftStatus; kbId?: string }): Promise<Paginated<AIDraft>> {
    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;
    if (query.kbId) where.kbId = query.kbId;

    const findOptions: FindAndCountOptions = {
      where,
      order: [['created_at', 'DESC']],
      offset: (query.page - 1) * query.pageSize,
      limit: query.pageSize,
    };

    const { rows, count } = await this.model.findAndCountAll(findOptions);
    return buildPaginated(rows, count, { page: query.page, pageSize: query.pageSize });
  }

  public async countByStatus(status: DraftStatus): Promise<number> {
    return this.model.count({ where: { status } });
  }

  public async findByTargetDoc(docId: string, kbId?: string): Promise<AIDraft[]> {
    const where: Record<string, unknown> = { targetDocId: docId };
    if (kbId) where.kbId = kbId;
    return this.model.findAll({ where, order: [['created_at', 'DESC']] });
  }

  public async createPending(draft: AIDraftCreateInput): Promise<AIDraft> {
    try {
      return await this.model.create({
        kbId: draft.kbId,
        targetDocId: draft.targetDocId,
        draftPath: draft.draftPath,
        draftFormat: (draft.draftFormat as 'md') ?? 'md',
        originalHash: draft.originalHash,
        originalPath: draft.originalPath,
        instruction: draft.instruction,
        status: 'pending',
        backupPath: null,
        manualActionRequired: 0,
        confirmedAt: null,
        rejectedAt: null,
      } as never);
    } catch (err) {
      throw toSequelizeFailure(err, 'createPending', 'AIDraft');
    }
  }

  public async markConfirmed(
    draftId: string,
    backupPath?: string,
    manualActionRequired = false,
  ): Promise<number> {
    const [affected] = await this.model.update(
      {
        status: backupPath ? 'confirmed_sidecar' : 'confirmed',
        backupPath: backupPath ?? null,
        manualActionRequired: manualActionRequired ? 1 : 0,
        confirmedAt: new Date(),
      },
      { where: { id: draftId, status: 'pending' } },
    );
    return affected;
  }

  public async markRejected(draftId: string): Promise<number> {
    const [affected] = await this.model.update(
      {
        status: 'rejected',
        rejectedAt: new Date(),
      },
      { where: { id: draftId, status: 'pending' } },
    );
    return affected;
  }

  public async updateDraftPath(draftId: string, newPath: string): Promise<number> {
    const [affected] = await this.model.update(
      { draftPath: newPath },
      { where: { id: draftId } },
    );
    return affected;
  }
}
