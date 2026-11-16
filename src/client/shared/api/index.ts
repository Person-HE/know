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
  DistillDraftResult,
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

export { cognitiveKernelApi } from './cognitiveKernel';
// 与 ai.ts 的文档蒸馏 DistillRequest 重名，此处以别名导出避免重复标识符。
export type {
  DistillRequest as KernelDistillRequest,
  PrecipitateRequest,
  GenerateRequest,
  VerifyRequest,
  CalibrateRequest,
} from './cognitiveKernel';
