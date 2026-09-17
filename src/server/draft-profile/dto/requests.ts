// src/server/draft-profile/dto/requests.ts
import { z } from 'zod';
import { DRAFT_STATUS, COGNITION_SOURCES, COGNITION_CATEGORIES, COGNITION_DOMAINS, TOPIC_STATUSES } from '../models/enums';

/** POST /api/v1/drafts */
export const createDraftSchema = z
  .object({
    kbId: z.string().min(1, 'kbId 不能为空'),
    targetDocId: z.string().min(1, 'targetDocId 不能为空'),
    instruction: z.string().min(1, '改写指令不能为空').max(4000, '改写指令过长'),
  })
  .strict();
export type CreateDraftRequest = z.infer<typeof createDraftSchema>;

/** GET /api/v1/drafts */
export const listDraftsSchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(200).default(20),
    status: z.enum(DRAFT_STATUS).optional(),
    kbId: z.string().optional(),
  })
  .strict();
export type ListDraftsRequest = z.infer<typeof listDraftsSchema>;

/** POST /api/v1/drafts/:draftId/confirm */
export const confirmDraftSchema = z
  .object({})
  .strict()
  .optional();
export type ConfirmDraftRequest = z.infer<typeof confirmDraftSchema>;

/** POST /api/v1/drafts/:draftId/reject */
export const rejectDraftSchema = z
  .object({})
  .strict()
  .optional();
export type RejectDraftRequest = z.infer<typeof rejectDraftSchema>;

/** POST /api/v1/profile:onboarding:start */
export const startOnboardingSchema = z
  .object({
    maxRounds: z.number().int().min(1).max(20).optional(),
  })
  .strict();
export type StartOnboardingRequest = z.infer<typeof startOnboardingSchema>;

/** POST /api/v1/profile/onboarding/round */
export const submitRoundSchema = z
  .object({
    answer: z.string().min(1, '回答不能为空').max(2000, '回答过长'),
  })
  .strict();
export type SubmitRoundRequest = z.infer<typeof submitRoundSchema>;

/** POST /api/v1/cognitions */
export const createCognitionSchema = z
  .object({
    content: z.string().min(1, '内容不能为空').max(10000, '内容过长'),
  })
  .strict();
export type CreateCognitionRequest = z.infer<typeof createCognitionSchema>;

/** POST /api/v1/profile/cognitions/:cogId/answer */
export const answerFollowUpSchema = z
  .object({
    answer: z.string().min(1, '回答不能为空').max(2000, '回答过长'),
  })
  .strict();
export type AnswerFollowUpRequest = z.infer<typeof answerFollowUpSchema>;

/** GET /api/v1/cognitions */
export const listCognitionsSchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(200).default(20),
  })
  .strict();
export type ListCognitionsRequest = z.infer<typeof listCognitionsSchema>;

// ── 个人认知沉淀（M9） ────────────────────────────────────────────────────

/** POST /api/v1/cognitions/capture：从一条线索唤醒认知引导 */
export const captureSchema = z
  .object({
    clue: z.string().min(1, '线索不能为空').max(4000, '线索过长'),
    source: z.enum(COGNITION_SOURCES).optional(),
  })
  .strict();
export type CaptureRequest = z.infer<typeof captureSchema>;

/** POST /api/v1/cognitions/draft/:cogId/confirm 与 …/reject：空载荷 */
export const cognitionDecisionSchema = z.object({}).strict().optional();
export type CognitionDecisionRequest = z.infer<typeof cognitionDecisionSchema>;

/** GET /api/v1/profile/topics */
export const listTopicsSchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(200).default(20),
    status: z.enum(TOPIC_STATUSES).optional(),
  })
  .strict();
export type ListTopicsRequest = z.infer<typeof listTopicsSchema>;

/** POST /api/v1/profile/topics：新建主题册 */
export const createTopicSchema = z
  .object({
    title: z.string().min(1, '主题名不能为空').max(120, '主题名过长'),
  })
  .strict();
export type CreateTopicRequest = z.infer<typeof createTopicSchema>;

/** POST /api/v1/profile/topics/:topicId/merge：把碎片并进主题册 */
export const mergeTopicSchema = z
  .object({
    cogIds: z.array(z.string().min(1)).min(1, '至少选择一条认知碎片').max(100, '单次归并过多'),
  })
  .strict();
export type MergeTopicRequest = z.infer<typeof mergeTopicSchema>;

/** POST /api/v1/cognitions/refine：对上一轮回答继续精细化 */
export const refineSchema = z
  .object({
    cogId: z.string().min(1, 'cogId 不能为空'),
    answer: z.string().min(1, '回答不能为空').max(2000, '回答过长'),
    goal: z.enum(['boundary', 'evidence', 'phrasing', 'done']).optional(),
  })
  .strict();
export type RefineRequest = z.infer<typeof refineSchema>;

/** POST /api/v1/cognitions/draft/:cogId：提炼器空载荷 */
export const draftCognitionSchema = z.object({}).strict().optional();
export type DraftCognitionRequest = z.infer<typeof draftCognitionSchema>;

/** POST /api/v1/cognitions/draft/:cogId/reject：可带回炉理由 */
export const rejectCognitionSchema = z
  .object({
    reason: z.string().max(4000, '理由过长').optional(),
  })
  .strict()
  .optional();
export type RejectCognitionRequest = z.infer<typeof rejectCognitionSchema>;

/** POST /api/v1/cognitions/cluster：缺口聚类空载荷 */
export const clusterSchema = z.object({}).strict().optional();
export type ClusterRequest = z.infer<typeof clusterSchema>;
