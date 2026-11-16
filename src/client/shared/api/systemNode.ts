import client from './client';
import type {
  ApiResponse,
  Paginated,
  SystemNode,
  SystemNodeCandidate,
  SystemNodeGraph,
  SystemNodeEvidence,
  SystemNodeLink,
  EvolutionConflict,
  SystemNodeType,
  SystemNodeEvidenceRole,
  SystemNodeLinkRelation,
  CognitionDomain,
} from '../types';

// ── 请求体类型 ───────────────────────────────────────────────────────────────

export interface ListSystemNodesParams {
  page?: number;
  pageSize?: number;
  type?: SystemNodeType;
  domain?: CognitionDomain;
  confirmedOnly?: boolean;
}

export interface CreateSystemNodeRequest {
  type: SystemNodeType;
  title: string;
  statement: string;
  rationale?: string;
  domain?: CognitionDomain;
  parentNodeId?: string | null;
  confidence?: number;
}

export interface UpdateSystemNodeRequest {
  title?: string;
  statement?: string;
  rationale?: string;
  domain?: CognitionDomain;
  parentNodeId?: string | null;
  confidence?: number;
  confirmedAt?: string | null;
}

export interface AddEvidenceRequest {
  cogId: string;
  role: SystemNodeEvidenceRole;
  note?: string;
}

export interface LinkNodesRequest {
  childId: string;
  relation: SystemNodeLinkRelation;
}

export interface MergeNodesRequest {
  ids: string[];
  title: string;
  statement: string;
  rationale?: string;
  type?: SystemNodeType;
  domain?: CognitionDomain;
}

interface DeleteResult {
  deleted: boolean;
}

/**
 * T2 个人认知体系 API。后端挂载于 `/api/v1/system-nodes`。
 * 该体系是跨知识库的个人私有资产，不依赖 currentKbId。
 */
export const systemNodeApi = {
  list: async (params?: ListSystemNodesParams): Promise<Paginated<SystemNode>> => {
    const res = await client.get<ApiResponse<Paginated<SystemNode>>>('/system-nodes', { params });
    return res.data.data!;
  },

  create: async (data: CreateSystemNodeRequest): Promise<SystemNode> => {
    const res = await client.post<ApiResponse<SystemNode>>('/system-nodes', data);
    return res.data.data!;
  },

  get: async (nodeId: string): Promise<SystemNode> => {
    const res = await client.get<ApiResponse<SystemNode>>(`/system-nodes/${nodeId}`);
    return res.data.data!;
  },

  update: async (nodeId: string, data: UpdateSystemNodeRequest): Promise<SystemNode> => {
    const res = await client.put<ApiResponse<SystemNode>>(`/system-nodes/${nodeId}`, data);
    return res.data.data!;
  },

  remove: async (nodeId: string): Promise<DeleteResult> => {
    const res = await client.delete<ApiResponse<DeleteResult>>(`/system-nodes/${nodeId}`);
    return res.data.data!;
  },

  /** POST /system-nodes/:nodeId/confirm —— 用户裁定：候选转正 */
  confirm: async (nodeId: string): Promise<SystemNode> => {
    const res = await client.post<ApiResponse<SystemNode>>(`/system-nodes/${nodeId}/confirm`);
    return res.data.data!;
  },

  /** POST /system-nodes/generate —— 阶段2 蒸馏引擎：按域生成候选 */
  generate: async (domain: CognitionDomain): Promise<SystemNodeCandidate[]> => {
    const res = await client.post<ApiResponse<SystemNodeCandidate[]>>('/system-nodes/generate', { domain });
    return res.data.data!;
  },

  /** POST /system-nodes/merge —— 合并多个节点（阶段2 · 裁定） */
  merge: async (data: MergeNodesRequest): Promise<SystemNode> => {
    const res = await client.post<ApiResponse<SystemNode>>('/system-nodes/merge', data);
    return res.data.data!;
  },

  addEvidence: async (nodeId: string, data: AddEvidenceRequest): Promise<SystemNodeEvidence> => {
    const res = await client.post<ApiResponse<SystemNodeEvidence>>(
      `/system-nodes/${nodeId}/evidence`,
      data,
    );
    return res.data.data!;
  },

  removeEvidence: async (evidenceId: string): Promise<DeleteResult> => {
    const res = await client.delete<ApiResponse<DeleteResult>>(`/system-nodes/evidence/${evidenceId}`);
    return res.data.data!;
  },

  link: async (nodeId: string, data: LinkNodesRequest): Promise<SystemNodeLink> => {
    const res = await client.post<ApiResponse<SystemNodeLink>>(`/system-nodes/${nodeId}/links`, data);
    return res.data.data!;
  },

  unlink: async (linkId: string): Promise<DeleteResult> => {
    const res = await client.delete<ApiResponse<DeleteResult>>(`/system-nodes/links/${linkId}`);
    return res.data.data!;
  },

  /** GET /system-nodes/graph —— 阶段3 体系图谱（彩色边） */
  graph: async (domain?: CognitionDomain): Promise<SystemNodeGraph> => {
    const res = await client.get<ApiResponse<SystemNodeGraph>>('/system-nodes/graph', {
      params: domain ? { domain } : undefined,
    });
    return res.data.data!;
  },

  /** GET /system-nodes/conflicts —— 阶段3 演化矛盾（默认域 'self'） */
  conflicts: async (domain: CognitionDomain = 'self', cogId?: string): Promise<EvolutionConflict[]> => {
    const res = await client.get<ApiResponse<EvolutionConflict[]>>('/system-nodes/conflicts', {
      params: cogId ? { domain, cogId } : { domain },
    });
    return res.data.data!;
  },
};
