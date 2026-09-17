// src/server/draft-profile/controllers/CaptureController.ts
import type { NextFunction, Request, Response } from 'express';
import { ok } from '../../common/index';
import type { CaptureService } from '../services/CaptureService';
import type {
  CaptureRequest,
  ClusterRequest,
  CognitionDecisionRequest,
  CreateTopicRequest,
  DraftCognitionRequest,
  ListTopicsRequest,
  MergeTopicRequest,
  RefineRequest,
  RejectCognitionRequest,
} from '../dto/requests';

export class CaptureController {
  public constructor(private readonly captureService: CaptureService) {}

  public captureHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as CaptureRequest;
      const result = await this.captureService.capture({ clue: body.clue, source: body.source });
      res.status(201).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public refineHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as RefineRequest;
      const result = await this.captureService.refine({
        cogId: body.cogId,
        answer: body.answer,
        goal: body.goal,
      });
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public draftHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      void req.body as DraftCognitionRequest;
      const result = await this.captureService.createDraft(req.params.cogId);
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public confirmHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      void req.body as CognitionDecisionRequest;
      const result = await this.captureService.confirmDraft(req.params.cogId);
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public rejectHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = (req.body ?? {}) as RejectCognitionRequest;
      const result = await this.captureService.rejectDraft(req.params.cogId, body?.reason);
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public clusterHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      void req.body as ClusterRequest;
      const result = await this.captureService.cluster();
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public coverageHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await this.captureService.getCoverageView();
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public listTopicsHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const q = req.query as unknown as ListTopicsRequest;
      const status = q.status === undefined ? undefined : q.status;
      const result = await this.captureService.listTopics(
        { page: q.page, pageSize: q.pageSize },
        status,
      );
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public createTopicHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as CreateTopicRequest;
      const result = await this.captureService.createTopic(body.title);
      res.status(201).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public mergeTopicHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as MergeTopicRequest;
      const result = await this.captureService.mergeTopic(req.params.topicId, body.cogIds);
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };
}