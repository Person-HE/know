/**
 * 领域类型 · 与后端契约对齐（自 src/renderer/types/domain.ts 拷贝适配）
 * 禁止在此发明字段；改动需与后端 DTO 同步。
 */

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

export interface FollowUpRound {
  role: 'assistant' | 'user';
  content: string;
  timestamp: string;
}

export type CognitionSource = 'manual' | 'conversation' | 'document' | 'feedback' | 'cross_app' | 'capture';
export type CognitionCategory = 'experience' | 'method' | 'viewpoint' | 'reasoning' | 'summary';
export type CognitionDomain = 'tech' | 'work' | 'study' | 'creation' | 'life' | 'social' | 'health' | 'finance' | 'self' | 'ai';
export type CognitionGoal = 'boundary' | 'evidence' | 'phrasing' | 'done';
export type TopicStatus = 'open' | 'consolidated';

export interface CognitionLog {
  id: string;
  content: string;
  aiExtra: Record<string, unknown>;
  followUpRounds: number;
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

export interface CognitionFollowUp {
  cogId: string;
  question: string;
  roundsUsed: number;
  maxRounds: number;
}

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

export interface CaptureResult {
  traceId: string;
  question: string;
  category: CognitionCategory;
  domain: CognitionDomain;
}

export interface CoverageEntry {
  category: CognitionCategory;
  domain: CognitionDomain;
  itemCount: number;
  thinness: number;
}

export interface CoverageView {
  entries: CoverageEntry[];
  toFill: Array<{ category: CognitionCategory; domain: CognitionDomain }>;
  thin: Array<{ category: CognitionCategory; domain: CognitionDomain }>;
  /** 各领域已确认的体系节点（T2）数量，后端可选返回 */
  systemByDomain?: Partial<Record<CognitionDomain, number>>;
}

export interface CognitionTopic {
  id: string;
  title: string;
  sortOrder: string[];
  pieceCount: number;
  status: TopicStatus;
  createdAt: string;
  updatedAt: string;
}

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

export interface RefineResult {
  nextQuestion: string | null;
  goal: CognitionGoal;
  draft: CognitionDraft | null;
}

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
  messageCount: number;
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
  /** 后端 /documents/{id}/preview 不返回这两个字段，保持可选以对齐真实契约 */
  encoding?: string;
  truncated?: boolean;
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

export interface DocumentTextContent {
  docId: string;
  ext: string;
  fileName: string;
  content: string;
  sha256: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface WriteContentResult {
  docId: string;
  sizeBytes: number;
  mtimeMs: number;
  sha256: string;
  charCount: number | null;
  backupPath: string | null;
  reindexed: boolean;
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

/** 外链采集：来源平台 */
export type IngestPlatform = 'douyin' | 'wechat';

/** 外链抓取后的结构化内容 */
export interface WebIngestContent {
  platform: IngestPlatform;
  sourceUrl: string;
  title: string;
  body: string;
  author: string | null;
  /** 抖音视频文案 */
  scriptText: string | null;
  subtitleText: string | null;
  publishedAt: string | null;
  fetchedAt: string;
}

/** POST ingest-url 响应 */
export interface UrlIngestResult {
  previewOnly: boolean;
  document?: ResolvedDocument;
  content: WebIngestContent;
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
