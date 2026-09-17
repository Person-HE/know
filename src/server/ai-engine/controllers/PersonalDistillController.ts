// src/server/ai-engine/controllers/PersonalDistillController.ts
import type { NextFunction, Request, Response } from 'express';
import { ok, childLogger } from '../../common/index';
import type { PersonalDistillService } from '../services/PersonalDistillService';

const log = childLogger('ai-engine:PersonalDistillController');

/** 个人经验蒸馏路由 handler。铁律同 AiEngineController：无业务 if、一律 next(err)。 */
export class PersonalDistillController {
  public constructor(
    private readonly service: PersonalDistillService,
  ) {}

  /** POST /api/v1/personal-distill/scan — 列出白名单来源目录与候选 .md 文件 */
  public scanHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = (req.body ?? {}) as { sources?: string[] };
      const result = await this.service.scan(body.sources);
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  /** POST /api/v1/personal-distill/distill — 预览蒸馏结果（不落盘） */
  public distillHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = (req.body ?? {}) as { sources?: string[]; files?: string[] };
      const markdown = await this.service.distillToMarkdown({
        sources: body.sources,
        files: body.files,
      });
      res.status(200).json(ok({ markdown }, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  /** POST /api/v1/personal-distill/import — 沉淀进「个人知识库」KB 走正常 RAG */
  public importHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = (req.body ?? {}) as { markdown?: string; sources?: string[]; files?: string[] };
      const result = await this.service.importToPersonalKb({
        markdown: body.markdown,
        sources: body.sources,
        files: body.files,
      });
      log.info({ result }, '个人经验蒸馏 import 完成');
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };
}
