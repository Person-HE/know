/**
 * 个人认知体系（T2 · SystemNode）领域类型
 * 与后端 src/server/draft-profile/dto/SystemNodeDto.ts 契约对齐。
 * 禁止在此发明字段；改动需与后端 DTO 同步。
 */

import type { CognitionDomain } from './domain';

/** T2 体系节点类型：身份 / 原则 / 模型 / 框架 / 启发式 / 边界 */
export type SystemNodeType =
  | 'identity'
  | 'principle'
  | 'model'
  | 'framework'
  | 'heuristic'
  | 'boundary';

/** 证据边角色：支撑 / 矛盾 / 修正边界 */
export type SystemNodeEvidenceRole = 'support' | 'refute' | 'refine';

/** T2↔T2 泛化关系 */
export type SystemNodeLinkRelation = 'generalizes' | 'specializes' | 'relates';

/** 证据链（指回 T1 真实认知，不可模仿的根） */
export interface SystemNodeEvidence {
  id: string;
  nodeId: string;
  cogId: string;
  role: SystemNodeEvidenceRole;
  note: string;
  createdAt: string;
}

/** T2↔T2 泛化/矛盾关系 */
export interface SystemNodeLink {
  id: string;
  parentId: string;
  childId: string;
  relation: SystemNodeLinkRelation;
  createdAt: string;
}

/** T2 体系节点（已确认或待裁定） */
export interface SystemNode {
  id: string;
  type: SystemNodeType;
  title: string;
  statement: string;
  rationale: string;
  domain: string;
  parentNodeId: string | null;
  confidence: number;
  confirmedAt: string | null;
  vectorId: string | null;
  createdAt: string;
  updatedAt: string;
  /** 详情态附带：证据链 */
  evidence?: SystemNodeEvidence[];
  /** 详情态附带：与别的 T2 节点的泛化/矛盾关系 */
  links?: SystemNodeLink[];
}

/** 蒸馏引擎产出的候选节点（confirmedAt 为 null，等待用户裁定） */
export interface SystemNodeCandidate extends SystemNode {
  /** 候选引用的证据 cogId（已校验存在且在用户私有范围） */
  evidenceCogIds: string[];
}

/** 体系图谱（T3）节点（轻量，供前端渲染）。type 含 'cognition'：被证据边引用的 T1 认知叶子节点 */
export interface SystemNodeGraphNode {
  id: string;
  type: SystemNodeType | 'cognition';
  title: string;
  domain: string;
  confirmed: boolean;
}

/** 体系图谱边（按 role/relation 上色：support 绿 / refute 红 / refine 橙 / 泛化灰） */
export type SystemNodeEdgeColor = 'green' | 'red' | 'orange' | 'gray';

export interface SystemNodeGraphEdge {
  id: string;
  source: string;
  target: string;
  kind: 'evidence' | 'link';
  /** evidence: support|refute|refine；link: generalizes|specializes|relates */
  relation: string;
  color: SystemNodeEdgeColor;
}

export interface SystemNodeGraph {
  nodes: SystemNodeGraphNode[];
  edges: SystemNodeGraphEdge[];
}

/** 演化追踪：新认知冲击已有体系节点（阶段3 · 矛盾标红） */
export interface EvolutionConflict {
  nodeId: string;
  cogId: string;
  conflict: string;
  suggestedBoundary: string;
}

// ── 标签（与中文产品语义一致） ────────────────────────────────────────────────

export const SYSTEM_NODE_TYPE_LABELS: Record<SystemNodeType | 'cognition', string> = {
  identity: '身份',
  principle: '原则',
  model: '模型',
  framework: '框架',
  heuristic: '启发式',
  boundary: '边界',
  cognition: '认知源',
};

export const SYSTEM_NODE_EVIDENCE_LABELS: Record<SystemNodeEvidenceRole, string> = {
  support: '支撑',
  refute: '矛盾',
  refine: '修正边界',
};

export const SYSTEM_NODE_LINK_LABELS: Record<SystemNodeLinkRelation, string> = {
  generalizes: '泛化',
  specializes: '特化',
  relates: '相关',
};

export const SYSTEM_NODE_EDGE_COLOR_LABELS: Record<SystemNodeEdgeColor, string> = {
  green: '支撑',
  red: '矛盾',
  orange: '修正',
  gray: '泛化',
};

export const SYSTEM_NODE_TYPE_ORDER: SystemNodeType[] = [
  'identity',
  'principle',
  'model',
  'framework',
  'heuristic',
  'boundary',
];

export const DOMAIN_LABELS_FOR_SYSTEM: Record<CognitionDomain, string> = {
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
