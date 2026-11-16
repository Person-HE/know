// src/server/draft-profile/dto/SystemNodeDto.ts
import type {
  SystemNodeType,
  SystemNodeEvidenceRole,
  SystemNodeLinkRelation,
} from '../models/enums';

export interface SystemNodeEvidenceDto {
  id: string;
  nodeId: string;
  cogId: string;
  role: SystemNodeEvidenceRole;
  note: string;
  createdAt: string;
}

export interface SystemNodeLinkDto {
  id: string;
  parentId: string;
  childId: string;
  relation: SystemNodeLinkRelation;
  createdAt: string;
}

export interface SystemNodeDto {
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
  /** 详情态附带：证据链（指回 T1 真实认知，不可模仿的根） */
  evidence?: SystemNodeEvidenceDto[];
  /** 详情态附带：与别的 T2 节点的泛化/矛盾关系 */
  links?: SystemNodeLinkDto[];
}

/** 蒸馏引擎产出的候选节点（confirmedAt 为 null，等待用户裁定） */
export interface SystemNodeCandidateDto extends SystemNodeDto {
  /** 候选引用的证据 cogId（已校验存在且在用户私有范围） */
  evidenceCogIds: string[];
}

/** 体系图谱（T3）节点（轻量，供前端渲染） */
export interface SystemNodeGraphNode {
  id: string;
  type: SystemNodeType;
  title: string;
  domain: string;
  confirmed: boolean;
}

/** 体系图谱边（按 role/relation 上色：support 绿 / refute 红 / refine 橙 / 泛化灰） */
export interface SystemNodeGraphEdge {
  id: string;
  source: string;
  target: string;
  kind: 'evidence' | 'link';
  /** evidence: support|refute|refine；link: generalizes|specializes|relates */
  relation: string;
  color: 'green' | 'red' | 'orange' | 'gray';
}

export interface SystemNodeGraphDto {
  nodes: SystemNodeGraphNode[];
  edges: SystemNodeGraphEdge[];
}

/** 演化追踪：新认知冲击已有体系节点（阶段3 · 矛盾标红） */
export interface EvolutionConflictDto {
  nodeId: string;
  cogId: string;
  conflict: string;
  suggestedBoundary: string;
}
