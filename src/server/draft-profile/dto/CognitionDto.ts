// src/server/draft-profile/dto/CognitionDto.ts
import type {
  CognitionCategory,
  CognitionDomain,
  CognitionSource,
  TopicStatus,
} from '../models/enums';

export interface CognitionExtra {
  summary?: string;
  themes?: string[];
  insights?: string[];
  /** 过程层：事情如何展开、关键步骤与权衡（与经历/经验/认知并列留存） */
  process?: string[];
  /** 经历层：真实发生过的叙事（背景、节点、结果），禁止杜撰 */
  experience_narrative?: string;
  /** 经验层：可复用方法、踩坑规则、取舍原则 */
  reusable_method?: string[];
  /** 认知层：观点句 / 依据 / 边界 / 本人措辞镜像，供人格对齐输出 */
  claim?: string;
  evidence?: string[];
  boundary?: string;
  persona_phrasing?: string;
  /** 来源与维度坐标（冗余到列，便于聚合） */
  meta?: {
    source: CognitionSource;
    category: CognitionCategory;
    domain: CognitionDomain;
  };
  [key: string]: unknown;
}

export interface FollowUpRound {
  role: 'assistant' | 'user';
  content: string;
  timestamp: string;
}

export interface CognitionLogDto {
  id: string;
  content: string;
  aiExtra: CognitionExtra;
  followUpRounds: number;
  /**
   * 追问记录以「裸数组」序列化存储（DB 默认值 '[]'，服务层按数组 push/map）。
   * 此前此处声明为 { rounds: [...] }，与实际下发不符，会导致消费方取不到数据。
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

export interface FollowUpDto {
  cogId: string;
  question: string;
  roundsUsed: number;
  maxRounds: number;
}

// ── 个人认知沉淀 / 覆盖矩阵 / 主题册 ──────────────────────────────────────────

/** POST /cognitions/capture 返回：引导问题 + 维度坐标 */
export interface CaptureResultDto {
  traceId: string;
  question: string;
  category: CognitionCategory;
  domain: CognitionDomain;
}

/** 覆盖矩阵单元（一个 category × domain 坐标） */
export interface CoverageDto {
  category: CognitionCategory;
  domain: CognitionDomain;
  itemCount: number;
  thinness: number;
}

/** 覆盖矩阵全景（含全部坐标 + 缺失补齐 + 待补建议） */
export interface CoverageViewDto {
  entries: CoverageDto[];
  toFill: { category: CognitionCategory; domain: CognitionDomain }[];
  thin: { category: CognitionCategory; domain: CognitionDomain }[];
}

/** 主题册 DTO */
export interface CognitionTopicDto {
  id: string;
  title: string;
  sortOrder: string[];
  pieceCount: number;
  status: TopicStatus;
  createdAt: string;
  updatedAt: string;
}

/** 认知草稿（先草稿后确认）返回体：四层并列 */
export interface CognitionDraftDto {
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

/** 追问器单轮目标：逐轮逼边界/依据/措辞，done 时产出草稿 */
export type CognitionGoal = 'boundary' | 'evidence' | 'phrasing' | 'done';

/** refine 返回：仍有下一问则 nextQuestion 非空；否则已收拢为 draft */
export interface RefineResultDto {
  nextQuestion: string | null;
  goal: CognitionGoal;
  draft: CognitionDraftDto | null;
}
