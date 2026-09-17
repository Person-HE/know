// src/server/draft-profile/routes/draftRoutes.ts
import { Router } from 'express';
import { validateMiddleware } from '../../common/index';
import {
  createDraftSchema,
  listDraftsSchema,
  confirmDraftSchema,
  rejectDraftSchema,
} from '../dto/requests';
import type { DraftController } from '../controllers/DraftController';

export function buildDraftRouter(draftController: DraftController): Router {
  const router = Router();

  router.post('/drafts', validateMiddleware(createDraftSchema, 'body'), draftController.createHandler);
  router.get('/drafts', validateMiddleware(listDraftsSchema, 'query'), draftController.listHandler);
  router.get('/drafts/pending-count', draftController.pendingCountHandler);
  router.get('/drafts/:draftId', draftController.getByIdHandler);
  // 注意：不能用 `/drafts/:draftId:confirm` 这种写法——Express 会把相邻的两个 `:`
  // 都解析成 params（draftId="8"、confirm="4b...:confirm"），导致 controller 拿到错的 draftId。
  router.post('/drafts/:draftId/confirm', validateMiddleware(confirmDraftSchema, 'body'), draftController.confirmHandler);
  router.post('/drafts/:draftId/reject', validateMiddleware(rejectDraftSchema, 'body'), draftController.rejectHandler);
  router.get('/drafts/:draftId/diff', draftController.diffHandler);
  router.get('/drafts/:draftId/diff/:hunkIndex/inline', draftController.inlineDiffHandler);

  return router;
}
