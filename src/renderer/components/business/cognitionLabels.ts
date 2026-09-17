// src/renderer/components/business/cognitionLabels.ts
import type { CognitionCategory, CognitionDomain, TopicStatus, CognitionGoal } from '@/types';

export const CATEGORY_LABELS: Record<CognitionCategory, string> = {
  experience: '经历',
  method: '经验/方法',
  viewpoint: '认知/观点',
  reasoning: '思路/逻辑',
  summary: '总结',
};

export const DOMAIN_LABELS: Record<CognitionDomain, string> = {
  tech: '技术',
  work: '工作',
  study: '学习',
  creation: '创作',
  life: '生活',
  social: '社交',
  health: '健康',
  finance: '财务',
  self: '自我',
  ai: 'AI',
};

export const GOAL_LABELS: Record<CognitionGoal, string> = {
  boundary: '追问边界',
  evidence: '追问依据',
  phrasing: '追问表达',
  done: '完成收拢',
};

export const TOPIC_STATUS_LABELS: Record<TopicStatus, string> = {
  open: '采集中',
  consolidated: '已成型',
};

export const CATEGORY_ORDER: CognitionCategory[] = [
  'experience',
  'method',
  'viewpoint',
  'reasoning',
  'summary',
];

export const DOMAIN_ORDER: CognitionDomain[] = [
  'tech',
  'work',
  'study',
  'creation',
  'life',
  'social',
  'health',
  'finance',
  'self',
  'ai',
];