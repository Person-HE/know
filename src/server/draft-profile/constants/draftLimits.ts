// src/server/draft-profile/constants/draftLimits.ts

/** 单个草稿文件最大字节数（10MB） */
export const DRAFT_MAX_BYTES = 10 * 1024 * 1024;

/** 追问最大轮数 */
export const FOLLOW_UP_MAX_ROUNDS = 3;

/** Diff 单行最大字符数 */
export const DIFF_MAX_LINE_CHARS = 4000;

/** Diff 最大 hunk 数 */
export const DIFF_MAX_HUNKS = 500;

/** Inline diff 单行最大字符数 */
export const INLINE_MAX_LINE_CHARS = 2000;

/** Inline diff 最大 pairs 数 */
export const INLINE_MAX_PAIRS = 200;
