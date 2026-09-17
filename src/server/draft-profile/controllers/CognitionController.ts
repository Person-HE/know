// src/server/draft-profile/controllers/CognitionController.ts
import type { NextFunction, Request, Response } from 'express';
import { ok } from '../../common/index';
import type { CognitionService } from '../services/CognitionService';
import type { CreateCognitionRequest, ListCognitionsRequest } from '../dto/requests';

export class CognitionController {
  public constructor(private readonly cognitionService: CognitionService) {}

  public createHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as CreateCognitionRequest;
      const result = await this.cognitionService.createLog(body);
      res.status(201).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public listHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const q = req.query as unknown as ListCognitionsRequest;
      const result = await this.cognitionService.listLogs({
        page: q.page,
        pageSize: q.pageSize,
      });
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public deleteHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.cognitionService.deleteLog(req.params.cogId);
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };
}
