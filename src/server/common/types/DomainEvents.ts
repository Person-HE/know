// src/server/common/types/DomainEvents.ts

/** 全部领域事件名。新增事件必须同步更新本联合类型与 DOMAIN_EVENT_NAMES */
export type DomainEventName =
  | 'task.progress'
  | 'task.completed'
  | 'task.failed'
  | 'task.paused'
  | 'task.resumed'
  | 'import.completed'
  | 'document.parsed'
  | 'document.deleted'
  | 'draft.created'
  | 'draft.confirmed'
  | 'draft.rejected'
  | 'disk.warning'
  | 'setting.changed'
  | 'kb.readonly.changed'
  | 'graph.generated'
  | 'cognition.created'
  | 'cognition.followup.completed'
  | 'cognition.deleted'
  | 'cognition.draft_created'
  | 'cognition.confirmed'
  | 'cognition.topic_completed'
  | 'coverage.updated'
  | 'profile.onboarding.started'
  | 'profile.onboarding.completed'
  | 'profile.updated'
  | 'profile.tags.updated'
  | 'profile.onboarding.reset';

/** 运行期白名单，与上面的联合类型一一对应（契约测试断言二者相等） */
export const DOMAIN_EVENT_NAMES: readonly DomainEventName[] = [
  'task.progress', 'task.completed', 'task.failed', 'task.paused', 'task.resumed',
  'import.completed', 'document.parsed', 'document.deleted',
  'draft.created', 'draft.confirmed', 'draft.rejected',
  'disk.warning', 'setting.changed', 'kb.readonly.changed', 'graph.generated',
  'cognition.created', 'cognition.followup.completed', 'cognition.deleted',
  'cognition.draft_created', 'cognition.confirmed', 'cognition.topic_completed', 'coverage.updated',
  'profile.onboarding.started', 'profile.onboarding.completed',
  'profile.updated', 'profile.tags.updated', 'profile.onboarding.reset',
] as const;

/** 任务进度事件载荷（F-004：颗粒度细化至"第 X/Y 个文件"） */
export interface TaskProgressPayload {
  taskId: string;
  kbId: string;
  /** 任务类型：'import' | 'distill' | 'graph' | 'index' */
  taskType: string;
  /** 已处理单元数 */
  processed: number;
  /** 总单元数；未知时为 -1 */
  total: number;
  /** 进度百分比 0~100，整数 */
  progress: number;
  /** 当前处理条目的显示名，如 "第 8/20 个文件：报告.pdf"；已截断至 120 字符 */
  currentItem: string;
  occurredAt: string;
}

export interface TaskCompletedPayload {
  taskId: string;
  kbId: string;
  taskType: string;
  /** 处理成功的单元数 */
  succeeded: number;
  /** 跳过的单元数（权限不足等） */
  skipped: number;
  durationMs: number;
  occurredAt: string;
}

export interface TaskFailedPayload {
  taskId: string;
  kbId: string;
  taskType: string;
  /** 失败错误码，如 'AIF001' */
  errorCode: string;
  /** 用户可见提示，禁止含堆栈 */
  userMessage: string;
  occurredAt: string;
}

export interface TaskPausedPayload {
  taskId: string;
  kbId: string;
  /** checkpoint 文件绝对路径，已脱敏 */
  checkpointPath: string;
  processed: number;
  occurredAt: string;
}

export interface TaskResumedPayload {
  taskId: string;
  kbId: string;
  taskType: string;
  /** 从断点继续前已完成的单元数 */
  resumedFrom: number;
  occurredAt: string;
}

export interface ImportCompletedPayload {
  taskId: string;
  kbId: string;
  /** 新增文档数 */
  added: number;
  /** 因已存在而跳过的文档数 */
  skipped: number;
  totalFiles: number;
  durationMs: number;
  occurredAt: string;
}

export interface DocumentParsedPayload {
  docId: string;
  kbId: string;
  /** 解析出的字符总数 */
  charCount: number;
  occurredAt: string;
}

export interface DocumentDeletedPayload {
  docId: string;
  kbId: string;
  /** 文档相对知识库根目录的路径 */
  relPath: string;
  occurredAt: string;
}

export interface DraftCreatedPayload {
  draftId: string;
  kbId: string;
  targetDocId: string;
  /** 草稿文件绝对路径，已脱敏 */
  draftPath: string;
  occurredAt: string;
}

export interface DraftConfirmedPayload {
  draftId: string;
  kbId: string;
  targetDocId: string;
  /** 覆盖前备份的绝对路径，已脱敏；sidecar 模式为 null */
  backupPath: string | null;
  occurredAt: string;
}

export interface DraftRejectedPayload {
  draftId: string;
  kbId: string;
  targetDocId: string;
  occurredAt: string;
}

export interface DiskWarningPayload {
  /** 数据目录，已脱敏 %USER% */
  dataDir: string;
  freeBytes: number;
  thresholdBytes: number;
  occurredAt: string;
}

export interface SettingChangedPayload {
  key: string;
  isSecret: boolean;
  /** ⚠️ 刻意不含 value / oldValue —— 事件载荷禁止承载密钥 */
  changedAt: string;
}

export interface KbReadonlyChangedPayload {
  kbId: string;
  isReadonly: boolean;
  occurredAt: string;
}

export interface GraphGeneratedPayload {
  kbId: string;
  nodeCount: number;
  edgeCount: number;
  /** 节点是否因超过 2000 上限被截断（架构 8.4） */
  truncated: boolean;
  occurredAt: string;
}

export interface CognitionCreatedPayload {
  cogId: string;
  occurredAt: string;
}

export interface CognitionFollowupCompletedPayload {
  cogId: string;
  rounds: number;
  occurredAt: string;
}

export interface CognitionDeletedPayload {
  cogId: string;
  occurredAt: string;
}

export interface CognitionDraftCreatedPayload {
  cogId: string;
  category?: string;
  domain?: string;
  occurredAt: string;
}

export interface CognitionConfirmedPayload {
  cogId: string;
  category: string;
  domain: string;
  occurredAt: string;
}

export interface CognitionTopicCompletedPayload {
  topicId: string;
  occurredAt: string;
}

export interface CoverageUpdatedPayload {
  category: string;
  domain: string;
  itemCount: number;
  occurredAt: string;
}

export interface ProfileOnboardingStartedPayload {
  occurredAt: string;
}

export interface ProfileOnboardingCompletedPayload {
  occurredAt: string;
}

export interface ProfileUpdatedPayload {
  tags: string[];
  occurredAt: string;
}

export interface ProfileTagsUpdatedPayload {
  tags: string[];
  occurredAt: string;
}

export interface ProfileOnboardingResetPayload {
  occurredAt: string;
}

/** 事件名 → 载荷类型 的映射。EventBus 的类型安全由此保证 */
export interface DomainEventMap {
  'task.progress': TaskProgressPayload;
  'task.completed': TaskCompletedPayload;
  'task.failed': TaskFailedPayload;
  'task.paused': TaskPausedPayload;
  'task.resumed': TaskResumedPayload;
  'import.completed': ImportCompletedPayload;
  'document.parsed': DocumentParsedPayload;
  'document.deleted': DocumentDeletedPayload;
  'draft.created': DraftCreatedPayload;
  'draft.confirmed': DraftConfirmedPayload;
  'draft.rejected': DraftRejectedPayload;
  'disk.warning': DiskWarningPayload;
  'setting.changed': SettingChangedPayload;
  'kb.readonly.changed': KbReadonlyChangedPayload;
  'graph.generated': GraphGeneratedPayload;
  'cognition.created': CognitionCreatedPayload;
  'cognition.followup.completed': CognitionFollowupCompletedPayload;
  'cognition.deleted': CognitionDeletedPayload;
  'cognition.draft_created': CognitionDraftCreatedPayload;
  'cognition.confirmed': CognitionConfirmedPayload;
  'cognition.topic_completed': CognitionTopicCompletedPayload;
  'coverage.updated': CoverageUpdatedPayload;
  'profile.onboarding.started': ProfileOnboardingStartedPayload;
  'profile.onboarding.completed': ProfileOnboardingCompletedPayload;
  'profile.updated': ProfileUpdatedPayload;
  'profile.tags.updated': ProfileTagsUpdatedPayload;
  'profile.onboarding.reset': ProfileOnboardingResetPayload;
}

/** 事件处理函数类型 */
export type DomainEventHandler<K extends DomainEventName> = (
  payload: DomainEventMap[K],
) => void;

/** 退订函数 */
export type Unsubscribe = () => void;
