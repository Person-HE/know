// src/server/kb-doc/controllers/KnowledgeBaseController.ts
import type { NextFunction, Request, Response } from 'express';
import { ok } from '../../common/index';
import { ValidationError, ERROR_CODES } from '../../common/index';
import type { KnowledgeBaseService } from '../services/KnowledgeBaseService';
import type { CreateKbRequest, UpdateKbRequest, SetReadonlyRequest } from '../dto/requests';

/** kbId 参数归一化（非法 → SYSP004，与 validateMiddleware 语义一致） */
function toKbId(raw: string | undefined): number {
  const v = Number(raw);
  if (!Number.isInteger(v) || v <= 0) {
    throw new ValidationError(ERROR_CODES.SYSP004, { target: 'params', path: ['kbId'] });
  }
  return v;
}

/** 知识库 CRUD 路由 handler。严格铁律：无业务 if、无 Repository、一律 next(err)。 */
export class KnowledgeBaseController {
  public constructor(private readonly kbService: KnowledgeBaseService) {}

  public createKbHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as CreateKbRequest;
      const dto = await this.kbService.create(body);
      res.status(201).json(ok(dto, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public listKbsHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const list = await this.kbService.list();
      res.status(200).json(ok(list, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public getKbHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const dto = await this.kbService.getDtoByIdOrThrow(toKbId(req.params.kbId));
      res.status(200).json(ok(dto, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public updateKbHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as UpdateKbRequest;
      const dto = await this.kbService.update(toKbId(req.params.kbId), body);
      res.status(200).json(ok(dto, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public deleteKbHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.kbService.delete(toKbId(req.params.kbId));
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public setReadonlyHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as SetReadonlyRequest;
      const dto = await this.kbService.setReadonly(toKbId(req.params.kbId), body.isReadonly);
      res.status(200).json(ok(dto, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };
}