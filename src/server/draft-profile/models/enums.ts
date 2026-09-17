// src/server/draft-profile/models/enums.ts
export const DRAFT_STATUS = ['pending', 'confirmed', 'confirmed_sidecar', 'rejected'] as const;
export type DraftStatus = (typeof DRAFT_STATUS)[number];

export const DRAFT_FORMATS = ['md', 'txt'] as const;
export type DraftFormat = (typeof DRAFT_FORMATS)[number];

export const OVERWRITE_POLICIES = ['overwrite', 'sidecar'] as const;
export type OverwritePolicy = (typeof OVERWRITE_POLICIES)[number];

export const ONBOARDING_STATES = ['not_started', 'in_progress', 'completed'] as const;
export type OnboardingState = (typeof ONBOARDING_STATES)[number];

/** 认知采集来源（层次轴之外的可追溯来源） */
export const COGNITION_SOURCES = ['manual', 'conversation', 'document', 'feedback', 'cross_app', 'capture'] as const;
export type CognitionSource = (typeof COGNITION_SOURCES)[number];

/** 认知层次轴：经历 → 经验 → 认知/观点 → 思路/逻辑 → 总结 */
export const COGNITION_CATEGORIES = ['experience', 'method', 'viewpoint', 'reasoning', 'summary'] as const;
export type CognitionCategory = (typeof COGNITION_CATEGORIES)[number];

/** 认知内容所在领域轴 */
export const COGNITION_DOMAINS = [
  'tech', 'work', 'study', 'creation', 'life', 'social', 'health', 'finance', 'self', 'ai',
] as const;
export type CognitionDomain = (typeof COGNITION_DOMAINS)[number];

/** 主题册状态 */
export const TOPIC_STATUSES = ['open', 'consolidated'] as const;
export type TopicStatus = (typeof TOPIC_STATUSES)[number];
