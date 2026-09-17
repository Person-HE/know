// src/server/kb-doc/controllers/ImportController.ts
import type { NextFunction, Request, Response } from 'express';
import { ok, ValidationError, ERROR_CODES } from '../../common/index';
import type { ImportService } from '../services/ImportService';
import type { StartImportRequest } from '../dto/requests';

function toKbId(raw: string | undefined): number {
  const v = Number(raw);
  if (!Number.isInteger(v) || v <= 0) {
    throw new ValidationError(ERROR_CODES.SYSP004, { target: 'params', path: ['kbId'] });
  }
  return v;
}

/** 导入路由 handler（POST /knowledge-bases/:kbId/imports）。 */
export class ImportController {
  public constructor(private readonly importService: ImportService) {}

  public startImportHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as StartImportRequest;
      const result = await this.importService.startImport(toKbId(req.params.kbId), body.target, body.recursive);
      res.status(202).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };
}