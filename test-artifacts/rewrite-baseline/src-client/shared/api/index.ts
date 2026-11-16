export { default as client, bootstrapToken, refreshLocalToken } from './client';
export { default as queryClient } from './queryClient';
export * from './queryKeys';

export { kbApi } from './kb';
export type { CreateKbRequest, UpdateKbRequest, SetReadonlyRequest } from './kb';

export { documentApi } from './documents';
export type {
  ListDocumentsParams,
  ScanRequest,
  UpdateContentRequest,
  CreateDocumentRequest,
  IngestUrlRequest,
} from './documents';

export { taskApi } from './tasks';
export type { ListTasksParams } from './tasks';

export {
  chatApi,
  costApi,
  distillApi,
  personalDistillApi,
} from './ai';
export type {
  AskRequest,
  AskResponse,
  ChatSessionRequest,
  ChatSessionResponse,
  ListSessionsOptions,
  CostEstimateRequest,
  CostEstimateResponse,
  DistillRequest,
  DistillSourceStatus,
  DistillSourceFile,
  DistillScanResult,
  DistillImportResult,
  DistillDedupeResult,
  CategoryKey,
  DistillProvenance,
  DistillConfidence,
  DistillFreshness,
  DistillMeta,
} from './ai';

export { graphApi } from './graph';
export type { GenerateGraphRequest, UpdateEdgesRequest, ExportFormat } from './graph';

export { draftApi } from './drafts';
export type {
  ListDraftsParams,
  CreateDraftRequest,
  DiffLine,
  DiffHunk,
  DiffStats,
  DiffDto,
  InlineDiff,
} from './drafts';

export { profileApi } from './profile';
export type {
  StartOnboardingRequest,
  SubmitRoundRequest,
  UpdateTagsRequest,
  CreateCognitionRequest,
  AnswerFollowUpRequest,
  ListCognitionsParams,
  CaptureParams,
  RefineParams,
  ListTopicsParams,
  MergeTopicParams,
  RejectDraftParams,
  OnboardingStartResponse,
  OnboardingRoundResponse,
} from './profile';

export { systemApi } from './system';
export type { AppSettingItem, MaskedSetting } from './system';

export { systemNodeApi } from './systemNode';
export type {
  ListSystemNodesParams,
  CreateSystemNodeRequest,
  UpdateSystemNodeRequest,
  AddEvidenceRequest,
  LinkNodesRequest,
  MergeNodesRequest,
} from './systemNode';
