/**
 * UI route paths.
 *
 * Knowledge-base UI routes use `/libraries` (product language).
 * Backend HTTP APIs remain `/knowledge-bases/...` — do not change API paths
 * to match UI routes.
 */
export const ROUTES = {
  ROOT: '/',
  HOME: '/',
  WORKSPACE: '/workspace',
  GRAPH: '/graph',
  CHAT: '/chat',
  DRAFTS: '/drafts',
  DRAFT_DETAIL: '/drafts/:draftId',
  PROFILE: '/profile',
  PROFILE_ONBOARDING: '/profile/onboarding',
  /** Library list (was /kb) */
  KB_LIST: '/libraries',
  /** Library settings (was /kb/:kbId/settings) */
  KB_SETTINGS: '/libraries/:kbId/settings',
  PERSONAL_DISTILL: '/personal-distill',
  COGNITIVE_SYSTEM: '/cognitive-system',
  /** 认知内核：替代旧 蒸馏 / 认知体系 / 个人画像（见 docs/cogkernel-design.md §三） */
  COGNITIVE_KERNEL: '/cognitive-kernel',
  SETTINGS: '/settings',
} as const;

export type RoutePath = (typeof ROUTES)[keyof typeof ROUTES];
