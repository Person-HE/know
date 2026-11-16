import client from './client';
import type {
  ApiResponse,
  ScanReport,
  CogKernelState,
  DistillResult,
  PrecipitateResult,
  GenerateResult,
  VerifyScore,
  CalibrateResult,
  KernelOperator,
  KernelView,
  ProfileView,
  ProfileSyncResult,
  ProfileEntryInput,
  ProfileAddResult,
} from '../types';

export interface DistillRequest {
  maxRecords?: number;
  maxSessions?: number;
}

export interface PrecipitateRequest {
  fmt?: string;
}

export interface GenerateRequest {
  topic: string;
  fmt?: string;
}

export interface VerifyRequest {
  text: string;
}

export interface CalibrateRequest {
  text: string;
  like?: boolean;
  note?: string;
}

export const cognitiveKernelApi = {
  /** 扫描 6 工具会话目录 + 个人记录数（诚实报命中，不编造） */
  scan: async (): Promise<ScanReport> => {
    const res = await client.post<ApiResponse<ScanReport>>('/cogkernel/scan');
    return res.data.data!;
  },

  /** 当前内核状态（就绪度 / 算子数 / 内核版本） */
  state: async (): Promise<CogKernelState> => {
    const res = await client.get<ApiResponse<CogKernelState>>('/cogkernel/state');
    return res.data.data!;
  },

  /** 从真实材料抽 8 类认知算子 + 事件锚 */
  distill: async (data?: DistillRequest): Promise<DistillResult> => {
    const res = await client.post<ApiResponse<DistillResult>>('/cogkernel/distill', data);
    return res.data.data!;
  },

  /** 把 established 算子编译成可装载内核 */
  precipitate: async (data?: PrecipitateRequest): Promise<PrecipitateResult> => {
    const res = await client.post<ApiResponse<PrecipitateResult>>('/cogkernel/precipitate', data);
    return res.data.data!;
  },

  /** 装载内核零检索生成（以他的逻辑产出） */
  generate: async (data: GenerateRequest): Promise<GenerateResult> => {
    const res = await client.post<ApiResponse<GenerateResult>>('/cogkernel/generate', data);
    return res.data.data!;
  },

  /** 机械校验生成文本的 me-ness */
  verify: async (data: VerifyRequest): Promise<VerifyScore> => {
    const res = await client.post<ApiResponse<VerifyScore>>('/cogkernel/verify', data);
    return res.data.data!;
  },

  /** 他标像/不像 → 回写约束 */
  calibrate: async (data: CalibrateRequest): Promise<CalibrateResult> => {
    const res = await client.post<ApiResponse<CalibrateResult>>('/cogkernel/calibrate', data);
    return res.data.data!;
  },

  /** 算子列表（按类型/状态筛选） */
  operators: async (params?: { otype?: string; status?: string }): Promise<KernelOperator[]> => {
    const res = await client.get<ApiResponse<KernelOperator[]>>('/cogkernel/operators', { params });
    return res.data.data!;
  },

  /** 内核视图（结构化载荷 + 可粘贴文本块） */
  kernel: async (): Promise<KernelView> => {
    const res = await client.get<ApiResponse<KernelView>>('/cogkernel/kernel');
    return res.data.data!;
  },

  /** 只导出内核文本块（供外部 AI 粘贴） */
  context: async (): Promise<{ contextBlock: string; version: number }> => {
    const res = await client.get<ApiResponse<{ contextBlock: string; version: number }>>('/cogkernel/context');
    return res.data.data!;
  },

  /** 个人画像全量读取：八类表面条目 + 认知内核 */
  profile: async (): Promise<ProfileView> => {
    const res = await client.get<ApiResponse<ProfileView>>('/cogkernel/profile');
    return res.data.data!;
  },

  /** 把蒸馏沉淀投影到个人知识库的个人画像目录（幂等） */
  syncProfile: async (): Promise<ProfileSyncResult> => {
    const res = await client.post<ApiResponse<ProfileSyncResult>>('/cogkernel/profile/sync');
    return res.data.data!;
  },

  /** 手动输入一条表面条目（写库后自动重投影） */
  addEntry: async (data: ProfileEntryInput): Promise<ProfileAddResult> => {
    const res = await client.post<ApiResponse<ProfileAddResult>>('/cogkernel/profile/entries', data);
    return res.data.data!;
  },
};
