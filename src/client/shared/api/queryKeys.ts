/** Query key 宸ュ巶 路 涓庡悗绔祫婧愪竴涓€瀵瑰簲 */
export const kbKeys = {
  all: ['kbs'] as const,
  lists: () => [...kbKeys.all, 'list'] as const,
  list: () => [...kbKeys.lists()] as const,
  details: () => [...kbKeys.all, 'detail'] as const,
  detail: (id: number) => [...kbKeys.details(), id] as const,
};

export const documentKeys = {
  all: ['documents'] as const,
  lists: () => [...documentKeys.all, 'list'] as const,
  list: (kbId: number) => [...documentKeys.lists(), kbId] as const,
  details: () => [...documentKeys.all, 'detail'] as const,
  detail: (docId: string) => [...documentKeys.details(), docId] as const,
  tree: (kbId: number) => [...documentKeys.all, 'tree', kbId] as const,
  preview: (docId: string) => [...documentKeys.all, 'preview', docId] as const,
};

export const taskKeys = {
  all: ['tasks'] as const,
  lists: () => [...taskKeys.all, 'list'] as const,
  list: () => [...taskKeys.lists()] as const,
  details: () => [...taskKeys.all, 'detail'] as const,
  detail: (id: string) => [...taskKeys.details(), id] as const,
  progress: (id: string) => [...taskKeys.all, 'progress', id] as const,
};

export const graphKeys = {
  all: ['graph'] as const,
  data: (kbId: number) => [...graphKeys.all, 'data', kbId] as const,
  meta: (kbId: number) => [...graphKeys.all, 'meta', kbId] as const,
};

export const chatKeys = {
  all: ['chat'] as const,
  sessionsList: (kbId: number) => [...chatKeys.all, 'sessionsList', kbId] as const,
  sessions: (kbId: number) => [...chatKeys.all, 'sessions', kbId] as const,
  history: (kbId: number, sessionId: string) =>
    [...chatKeys.all, 'history', kbId, sessionId] as const,
};

export const draftKeys = {
  all: ['drafts'] as const,
  lists: () => [...draftKeys.all, 'list'] as const,
  list: (filters?: Record<string, unknown>) => [...draftKeys.lists(), filters] as const,
  details: () => [...draftKeys.all, 'detail'] as const,
  detail: (id: string) => [...draftKeys.details(), id] as const,
  pendingCount: () => [...draftKeys.all, 'pendingCount'] as const,
};

export const profileKeys = {
  all: ['profile'] as const,
  current: () => [...profileKeys.all, 'current'] as const,
  cognitions: () => [...profileKeys.all, 'cognitions'] as const,
  cognitionList: (filters?: Record<string, unknown>) =>
    filters
      ? [...profileKeys.cognitions(), 'list', filters] as const
      : [...profileKeys.cognitions(), 'list'] as const,
  coverage: () => [...profileKeys.all, 'coverage'] as const,
  topics: (params?: Record<string, unknown>) =>
    params
      ? [...profileKeys.all, 'topics', params] as const
      : [...profileKeys.all, 'topics'] as const,
};

export const systemKeys = {
  all: ['system'] as const,
  health: () => [...systemKeys.all, 'health'] as const,
  settings: () => [...systemKeys.all, 'settings'] as const,
};

export const systemNodeKeys = {
  all: ['systemNodes'] as const,
  lists: () => [...systemNodeKeys.all, 'list'] as const,
  list: (filters?: Record<string, unknown>) =>
    filters
      ? [...systemNodeKeys.lists(), filters] as const
      : [...systemNodeKeys.lists()] as const,
  detail: (id: string) => [...systemNodeKeys.all, 'detail', id] as const,
  graph: (domain?: string) =>
    domain ? ([...systemNodeKeys.all, 'graph', domain] as const) : ([...systemNodeKeys.all, 'graph'] as const),
  conflicts: (domain: string = 'self', cogId?: string) =>
    [...systemNodeKeys.all, 'conflicts', domain, cogId ?? null] as const,
};

/** 认知内核（替代旧 蒸馏 / 认知体系 / 个人画像） */
export const cognitiveKernelKeys = {
  all: ['cognitiveKernel'] as const,
  state: () => [...cognitiveKernelKeys.all, 'state'] as const,
  scan: () => [...cognitiveKernelKeys.all, 'scan'] as const,
  operators: (filters?: Record<string, unknown>) =>
    filters
      ? [...cognitiveKernelKeys.all, 'operators', filters] as const
      : [...cognitiveKernelKeys.all, 'operators'] as const,
  kernel: () => [...cognitiveKernelKeys.all, 'kernel'] as const,
  context: () => [...cognitiveKernelKeys.all, 'context'] as const,
  profile: () => [...cognitiveKernelKeys.all, 'profile'] as const,
};

