import client from './client';
import type {
  ApiResponse,
  UserProfile,
  CognitionLog,
  CreateCognitionResult,
  Paginated,
  CaptureResult,
  CoverageView,
  CognitionTopic,
  RefineResult,
  CognitionSource,
  CognitionGoal,
  CognitionCategory,
  CognitionDomain,
  TopicStatus,
} from '../types';

export interface StartOnboardingRequest {
  maxRounds?: number;
}

export interface SubmitRoundRequest {
  answer: string;
}

export interface UpdateTagsRequest {
  tags: string[];
}

export interface CreateCognitionRequest {
  content: string;
}

export interface AnswerFollowUpRequest {
  answer: string;
}

export interface ListCognitionsParams {
  page?: number;
  pageSize?: number;
}

// ── Personal cognition capture (M9) ───────────────────────────────────────

export interface CaptureParams {
  clue: string;
  source?: CognitionSource;
}

export interface RefineParams {
  cogId: string;
  answer: string;
  goal?: CognitionGoal;
}

export interface ListTopicsParams {
  page?: number;
  pageSize?: number;
  status?: TopicStatus;
}

export interface MergeTopicParams {
  cogIds: string[];
}

export interface RejectDraftParams {
  reason?: string;
}

export interface OnboardingStartResponse {
  question: string;
  round: number;
}

export interface OnboardingRoundResponse {
  question: string;
  round: number;
  done: boolean;
}

export const profileApi = {
  get: async () => {
    const res = await client.get<ApiResponse<UserProfile>>('/profile');
    return res.data.data!;
  },

  startOnboarding: async (data?: StartOnboardingRequest) => {
    const res = await client.post<ApiResponse<OnboardingStartResponse>>('/profile/onboarding/start', data);
    return res.data.data!;
  },

  submitRound: async (data: SubmitRoundRequest) => {
    const res = await client.post<ApiResponse<OnboardingRoundResponse>>('/profile/onboarding/round', data);
    return res.data.data!;
  },

  finalize: async () => {
    await client.post('/profile:onboarding:finalize');
  },

  updateTags: async (data: UpdateTagsRequest) => {
    await client.put('/profile/tags', data);
  },

  reset: async () => {
    await client.post('/profile:onboarding:reset');
  },

  listCognitions: async (params?: ListCognitionsParams) => {
    const res = await client.get<ApiResponse<Paginated<CognitionLog>>>('/cognitions', { params });
    return res.data.data!;
  },

  // Backend returns { log, followUp }, not a bare CognitionLog
  createCognition: async (data: CreateCognitionRequest) => {
    const res = await client.post<ApiResponse<CreateCognitionResult>>('/cognitions', data);
    return res.data.data!;
  },

  deleteCognition: async (cogId: string) => {
    await client.delete(`/cognitions/${cogId}`);
  },

  answerFollowUp: async (cogId: string, data: AnswerFollowUpRequest) => {
    const res = await client.post<ApiResponse<CreateCognitionResult>>(
      `/profile/cognitions/${cogId}/answer`,
      data,
    );
    return res.data.data!;
  },

  // ── Personal cognition capture (M9) ─────────────────────────────────────

  getCoverage: async (): Promise<CoverageView> => {
    const res = await client.get<ApiResponse<CoverageView>>('/profile/coverage');
    return res.data.data!;
  },

  capture: async (data: CaptureParams): Promise<CaptureResult> => {
    const res = await client.post<ApiResponse<CaptureResult>>('/cognitions/capture', data);
    return res.data.data!;
  },

  refine: async (data: RefineParams): Promise<RefineResult> => {
    const res = await client.post<ApiResponse<RefineResult>>('/cognitions/refine', data);
    return res.data.data!;
  },

  createDraft: async (cogId: string) => {
    const res = await client.post<ApiResponse<RefineResult['draft']>>(`/cognitions/draft/${cogId}`);
    return res.data.data!;
  },

  confirmDraft: async (cogId: string): Promise<CognitionLog> => {
    const res = await client.post<ApiResponse<CognitionLog>>(
      `/cognitions/draft/${cogId}/confirm`,
    );
    return res.data.data!;
  },

  rejectDraft: async (cogId: string, data?: RejectDraftParams) => {
    await client.post(`/cognitions/draft/${cogId}/reject`, data);
  },

  cluster: async () => {
    const res = await client.post<ApiResponse<{
      toFill: Array<{ category: CognitionCategory; domain: CognitionDomain }>;
      thin: Array<{ category: CognitionCategory; domain: CognitionDomain }>;
    }>>('/cognitions/cluster');
    return res.data.data!;
  },

  listTopics: async (params?: ListTopicsParams): Promise<Paginated<CognitionTopic>> => {
    const res = await client.get<ApiResponse<Paginated<CognitionTopic>>>('/profile/topics', { params });
    return res.data.data!;
  },

  createTopic: async (title: string): Promise<CognitionTopic> => {
    const res = await client.post<ApiResponse<CognitionTopic>>('/profile/topics', { title });
    return res.data.data!;
  },

  mergeTopic: async (topicId: string, data: MergeTopicParams): Promise<CognitionTopic> => {
    const res = await client.post<ApiResponse<CognitionTopic>>(
      `/profile/topics/${topicId}/merge`,
      data,
    );
    return res.data.data!;
  },
};
