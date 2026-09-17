export interface KnowledgeBase {
  id: number;
  name: string;
  description: string | null;
  isReadonly: boolean;
  docCount: number;
  totalSizeBytes: number;
  createdAt: string;
  updatedAt: string;
}

export type DocumentStatus = 'pending' | 'parsing' | 'indexed' | 'failed';

export interface Document {
  id: string;
  kbId: number;
  relPath: string;
  name: string;
  ext: string;
  docType: 'file' | 'dir';
  sizeBytes: number;
  mtimeMs: number;
  parseStatus: DocumentStatus;
  hasParsedText: boolean;
  pageCount: number | null;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  parseErrorCode: string | null;
  indexedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ResolvedDocument extends Document {
  title: string | null;
  summary: string | null;
  keywords: string[] | null;
  tags: string[] | null;
}

export type TaskType = 'import' | 'parse' | 'distill_file' | 'distill_folder' | 'graph' | 'index';
export type TaskStatus = 'pending' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';

export interface Task {
  id: string;
  kbId: number;
  type: TaskType;
  status: TaskStatus;
  priority: number;
  payload: TaskPayload;
  errorMessage: string | null;
  retryCount: number;
  maxRetries: number;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}

export type TaskPayload =
  | { kind: 'import'; kbId: string; sourcePath: string; options?: Record<string, unknown> }
  | { kind: 'parse'; kbId: string; docIds: string[] }
  | { kind: 'distill_file'; kbId: string; docId: string; maxChars?: number }
  | { kind: 'distill_folder'; kbId: string; folderRelPath: string; maxChars?: number; recursive?: boolean }
  | { kind: 'graph'; kbId: string; fullRebuild: boolean; topM: number; simThreshold: number; minConfidence: number }
  | { kind: 'index'; kbId: string; docIds?: string[]; forceReindex?: boolean };

export interface TaskProgress {
  taskId: string;
  phase: string;
  current: number;
  total: number;
  percent: number;
  message: string | null;
  updatedAt: string;
}

export interface GraphNode {
  id: string;
  label: string;
  degree: number;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  relationType: string;
  relationDesc: string;
  confidence: number;
  origin: string;
  isDirected: boolean;
  sourceTaskId: string | null;
  createdAt: string;
}

export interface GraphMeta {
  truncated: boolean;
  totalNodes: number;
  totalEdges: number;
  generatedAt: string;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
  meta: GraphMeta;
}

export type DraftStatus = 'pending' | 'confirmed' | 'confirmed_sidecar' | 'rejected';
export type DraftFormat = 'md' | 'txt';

export interface AIDraft {
  id: string;
  kbId: string;
  targetDocId: string;
  draftPath: string;
  draftFormat: DraftFormat;
  originalHash: string;
  originalPath: string;
  instruction: string;
  status: DraftStatus;
  backupPath: string | null;
  manualActionRequired: number;
  confirmedAt: string | null;
  rejectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type OnboardingState = 'not_started' | 'in_progress' | 'completed';

export interface UserProfile {
  id: number;
  tags: string[];
  preferences: Record<string, unknown>;
  onboardingDone: boolean;
  onboardingMaxRounds: number;
  onboardingTranscript: OnboardingRound[];
  vectorId: string | null;
  updatedAt: string;
}

export interface OnboardingRound {
  question: string;
  answer: string;
}

/**
 * 一轮追问。与后端 dto/CognitionDto.ts 的 FollowUpRound 对齐：
 * 后端落库结构为 { role, content, timestamp }，此前前端误写为 { question, answer }。
 */
export interface FollowUpRound {
  role: 'assistant' | 'user';
  content: string;
  timestamp: string;
}

export interface CognitionLog {
  id: string;
  content: string;
  /** 四层并列：process / experience_narrative / reusable_method / claim… */
  aiExtra: Record<string, unknown>;
  followUpRounds: number;
  /**
   * 追问记录为裸数组（后端 DB 默认值 '[]'，服务层按数组 push/map）。
   * 注意：后端 dto 曾声明为 { rounds: [...] }，与运行时不符，已同步修正。
   */
  followUpTranscript: FollowUpRound[];
  vectorId: string | null;
  source: CognitionSource;
  category: CognitionCategory;
  domain: CognitionDomain;
  topicId: string | null;
  confirmedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 后端 FollowUpDto */
export interface CognitionFollowUp {
  cogId: string;
  question: string;
  roundsUsed: number;
  maxRounds: number;
}

// ── 个人认知沉淀（M9） ────────────────────────────────────────────────────

export type CognitionSource = 'manual' | 'conversation' | 'document' | 'feedback' | 'cross_app' | 'capture';
export type CognitionCategory = 'experience' | 'method' | 'viewpoint' | 'reasoning' | 'summary';
export type CognitionDomain = 'tech' | 'work' | 'study' | 'creation' | 'life' | 'social' | 'health' | 'finance' | 'self' | 'ai';
export type CognitionGoal = 'boundary' | 'evidence' | 'phrasing' | 'done';
export type TopicStatus = 'open' | 'consolidated';

/** aiExtra 中四层并列字段的读取形状（运行时从 Record 解析） */
export interface CognitionExtraLayers {
  process?: string[];
  experience_narrative?: string;
  reusable_method?: string[];
  claim?: string;
  evidence?: string[];
  boundary?: string;
  persona_phrasing?: string;
  summary?: string;
  themes?: string[];
  insights?: string[];
}

/** POST /cognitions/capture 返回：引导问题 + 维度坐标 */
export interface CaptureResult {
  traceId: string;
  question: string;
  category: CognitionCategory;
  domain: CognitionDomain;
}

/** 覆盖矩阵单元（一个 category × domain 坐标） */
export interface CoverageEntry {
  category: CognitionCategory;
  domain: CognitionDomain;
  itemCount: number;
  thinness: number;
}

/** 覆盖矩阵全景（含缺失补齐 + 待补建议） */
export interface CoverageView {
  entries: CoverageEntry[];
  toFill: Array<{ category: CognitionCategory; domain: CognitionDomain }>;
  thin: Array<{ category: CognitionCategory; domain: CognitionDomain }>;
}

/** 主题册 DTO */
export interface CognitionTopic {
  id: string;
  title: string;
  sortOrder: string[];
  pieceCount: number;
  status: TopicStatus;
  createdAt: string;
  updatedAt: string;
}

/** 认知草稿（先草稿后确认）返回体：四层并列 */
export interface CognitionDraft {
  cogId: string;
  process: string[];
  experience_narrative: string | null;
  reusable_method: string[];
  claim: string | null;
  evidence: string[];
  boundary: string | null;
  persona_phrasing: string | null;
  summary: string | null;
}

/** refine 返回：仍有下一问则 nextQuestion 非空；否则已收拢为 draft */
export interface RefineResult {
  nextQuestion: string | null;
  goal: CognitionGoal;
  draft: CognitionDraft | null;
}

/**
 * POST /cognitions 与 POST /profile:cognitions/:cogId/answer 的统一返回体。
 * 两者均返回 { log, followUp }，此前前端误标为单个 CognitionLog。
 */
export interface CreateCognitionResult {
  log: CognitionLog;
  followUp: CognitionFollowUp | null;
}

export interface ChatMessage {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string;
  sources?: Array<{ docId: string; relPath: string; chunk: string; score: number }>;
  usage?: TokenUsage;
}

export interface ChatSession {
  id: string;
  kbId: string;
  /** 该会话的消息条数 */
  messageCount: number;
  /** 首条 user 消息文本；无 user 消息时为 null */
  title: string | null;
  createdAt: string;
  updatedAt: string;
}

export type AIProviderType = 'openai-compat';

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number | null;
}

export type PreviewType = 'pdf' | 'docx' | 'markdown' | 'text' | 'image' | 'video' | 'binary';

export interface PreviewBase {
  docId: string;
  fileName: string;
  fileSize: number;
}

export interface PdfPreview extends PreviewBase {
  previewType: 'pdf';
  contentUrl: string;
  pageCount: number;
}

export interface DocxPreview extends PreviewBase {
  previewType: 'docx';
  contentUrl: string;
  pageCount: number | null;
}

export interface MarkdownPreview extends PreviewBase {
  previewType: 'markdown';
  contentUrl: string;
}

export interface TextPreview extends PreviewBase {
  previewType: 'text';
  contentUrl: string;
  encoding: string;
  truncated: boolean;
}

export interface ImagePreview extends PreviewBase {
  previewType: 'image';
  contentUrl: string;
  width: number;
  height: number;
  ocrApplied: boolean;
}

export interface VideoPreview extends PreviewBase {
  previewType: 'video';
  contentUrl: string;
  durationMs: number;
  width: number | null;
  height: number | null;
  codec: string | null;
  thumbnailUrl: string | null;
}

export interface BinaryPreview extends PreviewBase {
  previewType: 'binary';
  message: string;
  sha256: string;
}

export type Preview =
  | PdfPreview
  | DocxPreview
  | MarkdownPreview
  | TextPreview
  | ImagePreview
  | VideoPreview
  | BinaryPreview;

/** 编辑器读取的文档原文（未做任何提取变换） */
export interface DocumentTextContent {
  docId: string;
  /** 小写、无点扩展名 */
  ext: string;
  fileName: string;
  content: string;
  /** 内容 SHA-256，作为下次保存的乐观锁基准 */
  sha256: string;
  sizeBytes: number;
  mtimeMs: number;
}

/** 编辑器写回结果 */
export interface WriteContentResult {
  docId: string;
  sizeBytes: number;
  mtimeMs: number;
  sha256: string;
  /** 重新解析后的正文字符数；解析失败时为 null */
  charCount: number | null;
  /** 覆盖前备份路径；首次写入或跳过备份时为 null */
  backupPath: string | null;
  /** 向量索引是否同步重建 */
  reindexed: boolean;
  /** 索引未重建的原因；成功时为 null */
  reindexError: string | null;
}

export interface TreeNode {
  name: string;
  relPath: string;
  type: 'dir' | 'file';
  docId: string | null;
  parseStatus: DocumentStatus | null;
  fileSize: number | null;
  children: TreeNode[];
}

export interface ScanResult {
  scanned: number;
  added: number;
  changed: number;
  unchanged: number;
  removed: number;
  dirs: number;
  files: number;
  exceededLimits: boolean;
}

export interface ImportPreScan {
  totalFiles: number;
  skippedNoPermission: number;
  oversizeFiles: number;
  duplicated: number;
  limitHit: boolean;
}

export interface ImportResult {
  taskId: string;
  kbId: number;
  target: string;
  preScan: ImportPreScan;
}

export interface AppSettings {
  [key: string]: unknown;
}

export interface DiskInfo {
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
}

export interface HealthStatus {
  status: 'ok' | 'error';
  uptime: number;
  version: string;
}
