// src/server/draft-profile/controllers/ProfileController.ts
import type { NextFunction, Request, Response } from 'express';
import { ok, ValidationError, ERROR_CODES } from '../../common/index';
import type { UserProfileService } from '../services/UserProfileService';
import type { CognitionService } from '../services/CognitionService';
import type { StartOnboardingRequest, SubmitRoundRequest, AnswerFollowUpRequest } from '../dto/requests';

export class ProfileController {
  public constructor(
    private readonly profileService: UserProfileService,
    private readonly cognitionService?: CognitionService,
  ) {}

  public getHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const profile = await this.profileService.getProfile();
      res.status(200).json(ok(profile, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public startOnboardingHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as StartOnboardingRequest;
      const result = await this.profileService.startOnboarding(body);
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public submitRoundHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as SubmitRoundRequest;
      const result = await this.profileService.submitRound(body);
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public finalizeHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const profile = await this.profileService.finalizeProfile();
      res.status(200).json(ok(profile, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public updateTagsHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = req.body as { tags: string[] };
      if (!Array.isArray(body.tags)) {
        throw new ValidationError(ERROR_CODES.SYSP004, { target: 'body', path: ['tags'] });
      }
      const profile = await this.profileService.updateTags(body.tags);
      res.status(200).json(ok(profile, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public resetHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const profile = await this.profileService.resetOnboarding();
      res.status(200).json(ok(profile, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };

  public followUpHandler = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!this.cognitionService) {
        throw new ValidationError(ERROR_CODES.SYSF002, { reason: 'CognitionService 未注入' });
      }
      const body = req.body as AnswerFollowUpRequest;
      const cogId = req.params.cogId;
      const result = await this.cognitionService.answerFollowUp({ cogId, answer: body.answer });
      res.status(200).json(ok(result, req.ctx.requestId));
    } catch (err) {
      next(err);
    }
  };
}
