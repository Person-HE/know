// src/server/draft-profile/controllers/DraftController.ts
import type { NextFunction, Request, Response } from 'express';
import { ok, ValidationError, ERROR_CODES } from '../../common/index';
import type { DraftService } from '../services/DraftService';
import type { DraftCommitService } from '../services/DraftCommitService';
import type { DiffService } from '../services/DiffService';
import { toAIDraftDto } from '../dto/AIDraftDto';
import type { CreateDraftRequest, ListDraftsRequest } from '../dto/requests';

export class DraftController {
  public constructor(
    private readonly draftService: DraftService,
    private readonly draftCommitService: DraftCommitService,
    private readonly diffService: DiffService,
    private readonly docService?: {
      getByIdOrThrow(docId: string): Promise<{ id: string }>;
    },
  ) {}

  public createHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as CreateDraftRequest;
      const dto = await this.draftService.createDraft(body.kbId, {
        targetDocId: body.targetDocId,
        instruction: body.instruction,
      });
      res.status(201).json(ok(dto, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public listHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const q = req.query as unknown as ListDraftsRequest;
      const result = await this.draftService.listDrafts({
        page: q.page,
        pageSize: q.pageSize,
        status: q.status,
        kbId: q.kbId,
      });
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public pendingCountHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const count = await this.draftService.countPending();
      res.status(200).json(ok({ count }, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public getByIdHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const draft = await this.draftService.getByIdOrThrow(req.params.draftId);
      let targetDocExists = true;
      if (this.docService) {
        try {
          await this.docService.getByIdOrThrow(draft.targetDocId);
        } catch {
          targetDocExists = false;
        }
      }
      res.status(200).json(ok(toAIDraftDto(draft, targetDocExists), req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public confirmHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.draftCommitService.confirmDraft(req.params.draftId, req.body);
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public rejectHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.draftCommitService.rejectDraft(req.params.draftId, req.body);
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public diffHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const diff = await this.diffService.buildDiff(req.params.draftId);
      res.status(200).json(ok(diff, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public inlineDiffHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const hunkIndex = Number(req.params.hunkIndex);
      if (!Number.isInteger(hunkIndex) || hunkIndex < 0) {
        throw new ValidationError(ERROR_CODES.SYSP004, { target: 'params', path: ['hunkIndex'] });
      }
      const inline = await this.diffService.buildInlineDiff(req.params.draftId, hunkIndex);
      res.status(200).json(ok(inline, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };
}
