// src/server/common/types/Result.ts
import type { AppError } from '../errors/AppError';

/**
 * 判别联合结果类型。供不宜抛异常的内部流程使用（如缓存探测、可选路径）。
 * @template T 成功值类型
 * @template E 错误类型，默认 AppError
 */
export type Result<T, E = AppError> =
  | { ok: true; value: T }
  | { ok: false; error: E };

/** 构造成功结果 */
export function okResult<T>(value: T): Result<T> {
  return { ok: true, value };
}

/** 构造失败结果 */
export function errResult<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
