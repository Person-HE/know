/**
 * 认知内核（Cognitive Kernel）前端契约类型。
 * 与后端 know-rag/src/know_rag/self/* 对齐；禁止在此发明字段，改动需与后端同步。
 *
 * 内核的底层逻辑是 8 类认知算子（操作规则），不是内容描述——
 * 见后端 docs/cogkernel-design.md §2.5。
 */

/** 算子状态：seed(种子) / pending(锚点不足) / established(已锚定够事件) */
export type KernelStatus = 'seed' | 'pending' | 'established';

/** 8 类认知算子的稳定 code（与后端 OPERATOR_TYPE_CODES 一致） */
export type KernelOperatorType =
  | 'perception_filter'
  | 'meaning_engine'
  | 'value_axis'
  | 'emotion_grammar'
  | 'decision_algorithm'
  | 'tension_structure'
  | 'self_anchor'
  | 'voice_generation_rules';

/** 单条认知算子（后端 ck_operators 的驼峰投影） */
export interface KernelOperator {
  id: string;
  type: KernelOperatorType;
  rule: string;
  sourceRef: string;
  /** 锚定的真实事件 id 列表 */
  eventAnchorIds: string[];
  confidence: number;
  status: KernelStatus;
  createdAt: string;
  updatedAt: string;
}

/** 某一工具的会话扫描结果 */
export interface AgentScanRoot {
  roots: string[];
  hits: number;
  fileCount: number;
  files: Array<{ relPath: string; sizeBytes: number }>;
  parseErrors: number;
  /** 采样范围内带真实会话信号的文件数；hits 只是文本候选数，不等于可用会话数 */
  signalFileCount: number;
  yieldTier: 'none' | 'low' | 'medium' | 'high';
  expectedTier: string;
}

/**
 * 真实入口统计（/cogkernel/state 与 /cogkernel/scan）。
 * 认知体系最初的输入 = 个人知识库 + AI 工具会话记忆/记录蒸馏账本，
 * 二者是只读真实落点；self-kb/records 只是可选补充投放口。
 */
export interface CogKernelInputSources {
  roots: Array<{
    path: string;
    exists: boolean;
    files: number;
    records: number;
    ledgers: number;
    bytes: number;
  }>;
  /** record=个人知识库，ledger=AI 工具会话蒸馏账本 */
  byKind: Record<string, number>;
  personalFileCount: number;
  personalBytes: number;
  dropboxFileCount: number;
  dropboxPath: string;
  note: string;
}

/** 扫描报告（/cogkernel/scan） */
export interface ScanReport {
  tools: Record<string, AgentScanRoot>;
  recordCount: number;
  recordDir: string;
  inputSources: CogKernelInputSources;
  scannedAt: string;
  note: string;
}

/** 内核就绪度快照（/cogkernel/state；只读扫描缓存，不触发全量扫描） */
export interface CogKernelState {
  recordCount: number;
  inputSources: CogKernelInputSources;
  tools: Record<string, {
    hits: number;
    yieldTier: string;
    expectedTier: string;
    parseErrors?: number;
    /** 采样范围内的高信号会话文件数（未扫描时可能缺省） */
    signalFileCount?: number;
    roots?: string[];
  }>;
  /** true = 从未执行过扫描；此时 hits=0 表示「未扫描」，不是零命中 */
  scanPending: boolean;
  scannedAt: string | null;
  eventTotal: number;
  /** 落库来源统计：manual = 本人手写碎片；distill = 会话蒸馏沉淀 */
  entryOrigins?: { manual: number; distill: number; total: number };
  operatorsByStatus: Record<string, number>;
  operatorsByType: Record<string, number>;
  kernel: { version: number; createdAt: string } | null;
  eventAnchorMin: number;
  readiness: {
    hasRecordsOrSessions: boolean;
    hasEstablished: boolean;
    hasKernel: boolean;
  };
  note: string;
}

/** 蒸馏结果（/cogkernel/distill） */
export interface DistillResult {
  batches: number;
  eventsSeen: number;
  operatorsMerged: number;
  /** 本次蒸馏落库的表面条目数（认知体系八类） */
  entriesStored?: number;
  /** 按类别累计的条目数（D/P/G/T/C/E/X/Q） */
  entriesByCategory?: Record<string, number>;
  byStatus: Record<string, number>;
  byType: Record<string, number>;
  eventAnchorMin: number;
  established: number;
  pending: number;
  /** 全表按累加后真实锚点数重算 status 时被修正的行数（修复历史脏数据） */
  statusRecomputed: number;
  generatedBy: string;
  /** 蒸馏真正用过的真实文件（可溯源；配置/缓存/乱码不会出现在里面） */
  materialFiles: Array<{
    tool: string;
    relPath: string;
    signalScore: number;
    /** record=个人知识库 / ledger=蒸馏账本 / session=辅助行为信号 / dropbox=补充投放 */
    kind?: string;
  }>;
  /** 每批实际喂给模型的字符数（按截断后长度切批） */
  batchChars: number[];
  /** 真实入口与覆盖度：fedChars < sourceChars 表示被成本闸门截断，如实标注 */
  inputSources: {
    personalKbRoots: string[];
    chunksByKind: Record<string, number>;
    recordChunks: number;
    sessionChunks: number;
    sourceChars: number;
    fedChars: number;
    coverageLimited: boolean;
    note: string;
  };
}

/** 「规则在行动中」样例：现造的演示，非用户原话，不可当素材抄 */
export interface KernelSample {
  operatorType: KernelOperatorType | string;
  ruleApplied: string;
  text: string;
}

/** 声纹统计基线：由真实入口语料机械实测，非模型生成/非估计值 */
export interface KernelVoiceBaseline {
  measuredBy: string;
  sourceFiles: number;
  sourceChunksByKind?: Record<string, number>;
  lenVar: number;
  commaDensity: number;
  shortRatio: number;
  note: string;
}

/** 编译后的内核载荷（可装载 / 供外部 AI 粘贴） */
export interface KernelPayload {
  systemInstruction: string;
  constraints: string[];
  samples: KernelSample[];
  voiceModel: {
    statisticalFingerprint: string;
    signatureExpressions: string[];
    forbiddenWords: string[];
    /** 无真实记录语料时为 null（不填默认值） */
    measuredBaseline: KernelVoiceBaseline | null;
  };
  stanceIndex: Array<{ topic: string; stance: string }>;
  tensionSet: string[];
}

/** 编译结果（/cogkernel/precipitate） */
export interface PrecipitateResult {
  version: number;
  kernelId: number;
  payload: KernelPayload;
  operatorCount: number;
  constraintsFolded: number;
  /** 校准回写折叠进 voice_model 的词条数 */
  voiceModelFolded: number;
  /** 是否成功从真实记录语料机械实测到声纹基线 */
  voiceBaselineMeasured: boolean;
  /** 规则样例机械过滤结果：只剔除、不补造（真机 7b 常写第一人称虚构经历） */
  samplesKept?: number;
  samplesRejected?: string[];
  written: string[];
  generatedBy: string;
  measured: boolean;
}

/**
 * 机械套话闸门：真机 7b 模型常无视提示词里的语感禁令，仍吐编号八股。
 * 系统不阻断交付（不偷偷降级），但必须自带「这段不算他写的」标注。
 */
export interface AiFlavorGate {
  passed: boolean;
  hitCount: number;
  hits: string[];
  threshold: number;
  note: string;
}

/** 装载内核生成的产出（/cogkernel/generate） */
export interface GenerateResult {
  topic: string;
  fmt: string;
  text: string;
  model: string;
  measured: boolean;
  promptTokens: number | null;
  completionTokens: number | null;
  generatedBy: string;
  kernelVersion: number;
  zeroRetrieval: boolean;
  voiceGate: AiFlavorGate;
}

/** 声纹统计距离（生成文本 vs 机械实测基线） */
export interface VoiceDistance {
  /** 0=完全一致，1=最远；无基线时为 null */
  distance: number | null;
  /** 1 - distance，供综合分使用 */
  similarity: number | null;
  baseline: KernelVoiceBaseline | null;
  current: { lenVar: number; commaDensity: number; shortRatio: number } | null;
  note: string;
}

/** 事件可映射率（反编造硬核验，纯机械） */
export interface EventMappability {
  /** 无依据可核验、或文本零事实句时为 null；绝不把闸门空转按满分计 */
  rate: number | null;
  factualSentenceCount: number;
  mappedSentenceCount: number;
  unmappedFacts: Array<{ sentence: string; bestCoverage: number | null }>;
  mappedEventIds: string[];
  coverageThreshold: number;
  note: string;
}

/** me-ness 四项客观拆解（/cogkernel/verify） */
export interface VerifyScore {
  voiceMetrics: {
    score: number;
    sentenceCount: number;
    avgLen: number;
    lenVar: number;
    commaDensity: number;
    shortRatio: number;
    forbiddenHits: string[];
    signatureHits: string[];
  };
  voiceDistance: VoiceDistance;
  eventMappability: EventMappability;
  stanceConsistencyRate: number | null;
  tensionRetentionRate: number | null;
  stanceNotes: string;
  tensionNotes: string;
  llmMeasured: boolean;
  /** 四项是否均可测得 */
  componentAvailability: Record<string, boolean>;
  /** 四项齐全且机械套话闸门通过才有完整分，否则 null（不掺假填充） */
  overallMeNess: number | null;
  /** 仅按可测分项求均值，非完整评分；rejected 时为 null，避免虚高误导 */
  partialMeNess: number | null;
  /** measured=四项齐全 / incomplete=有缺项 / rejected=机械套话闸门否决 */
  meNessVerdict: 'measured' | 'incomplete' | 'rejected';
  measuredComponentCount: number;
  /** 机械套话检测（非模型自评），命中过多时否决评分 */
  aiFlavor: AiFlavorGate;
  honest: string;
}

/** 校准结果（/cogkernel/calibrate） */
export interface CalibrateResult {
  logged: boolean;
  like: boolean;
  constraintAdded: string | null;
  /** 「不像」反馈提炼出的声纹词表补充，下次 precipitate 折叠 */
  voiceModelAdded: { forbiddenWord?: string; signatureExpression?: string } | null;
  calibrationLog: string;
  note: string;
}

/* ── 个人画像：表面内容 + 认知内核 ───────────────────────────── */

/** 认知体系八类条目的稳定 code（与后端 PROFILE_CATEGORIES / 十文件 ledger 类别一致） */
export type ProfileCategoryCode = 'D' | 'P' | 'G' | 'T' | 'C' | 'E' | 'X' | 'Q';

/** 单条表面条目（他做了什么/经历了什么/说了什么原话） */
export interface ProfileEntry {
  entryNo: number;
  title: string;
  content: string;
  /** 仅 Q 类（原话）必有：逐字原话，一字不改 */
  quote: string;
  date: string;
  tool: string;
  sourceRef: string;
  /** distill=蒸馏沉淀 / manual=手动输入 */
  origin: string;
}

/** 单类条目分册 */
export interface ProfileCategory {
  code: ProfileCategoryCode;
  label: string;
  count: number;
  entries: ProfileEntry[];
}

/** 个人画像全量（/cogkernel/profile） */
export interface ProfileView {
  categories: ProfileCategory[];
  totalEntries: number;
  operatorsByStatus: Record<string, number>;
  kernel: { version: number; contextBlock: string } | null;
  profileDir: string;
  note: string;
}

/** 手动输入条目（POST /cogkernel/profile/entries） */
export interface ProfileEntryInput {
  category: ProfileCategoryCode;
  title: string;
  content: string;
  /** 仅 Q 类必填：逐字原话 */
  quote?: string;
  date?: string;
}

export interface ProfileAddResult {
  entryId: string | null;
  category: ProfileCategoryCode;
  syncedFiles: string[];
  totalEntries: number;
}

/** 投影个人画像目录（POST /cogkernel/profile/sync） */
export interface ProfileSyncResult {
  profileDir: string;
  written: string[];
  totalEntries: number;
  entriesByCategory: Record<string, number>;
  operators: number;
  kernelVersion: number | null;
  syncedAt: string;
}

/** 内核视图（/cogkernel/kernel） */
export interface KernelView {
  id: number;
  version: number;
  payload: KernelPayload;
  contextBlock: string;
  createdAt: string;
}

/** 8 类算子中文标签（前端展示用，与后端 OPERATOR_TYPES 顺序一致） */
export const KERNEL_OPERATOR_TYPE_LABELS: Record<KernelOperatorType, string> = {
  perception_filter: '感知滤波器',
  meaning_engine: '意义引擎',
  value_axis: '价值轴',
  emotion_grammar: '情绪语法',
  decision_algorithm: '决策算法',
  tension_structure: '张力结构',
  self_anchor: '自我锚',
  voice_generation_rules: '语感生成规则',
};

/** 8 类算子展示顺序 */
export const KERNEL_OPERATOR_TYPE_ORDER: KernelOperatorType[] = [
  'perception_filter',
  'meaning_engine',
  'value_axis',
  'emotion_grammar',
  'decision_algorithm',
  'tension_structure',
  'self_anchor',
  'voice_generation_rules',
];
