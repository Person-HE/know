// src/server/common/middleware/validateMiddleware.ts
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodTypeAny } from 'zod';
import { ValidationError } from '../errors/ValidationError';
import { logger } from '../logger/logger';

export type ValidateTarget = 'body' | 'query' | 'params';

/** 由首个 Zod issue 推断错误码：key 失配 → SYSP003，其余 → SYSP004 */
function inferCode(issue: { path?: (string | number)[] } | undefined): string {
  const last = issue?.path?.at(-1);
  if (last === 'key') {
    return 'SYSP003';
  }
  return 'SYSP004';
}

/**
 * 槽位 6。Zod schema 校验工厂，校验并归一化写回 req[target]。
 * 失败抛 SYSP003 / SYSP004（或调用方指定的码）。
 */
export function validateMiddleware<S extends ZodTypeAny>(
  schema: S,
  target: ValidateTarget,
  errorCode?: string,
): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const input = (req as unknown as Record<string, unknown>)[target];
    const result = schema.safeParse(input);
    if (!result.success) {
      const firstIssue = result.error.issues[0];
      const code = errorCode ?? inferCode(firstIssue);
      const message = firstIssue?.message ?? '参数校验失败';
      const path = (firstIssue?.path ?? []) as (string | number)[];
      logger.warn({ requestId: req.ctx.requestId, target, path }, '参数校验失败');
      next(new ValidationError(code, { target, path, detail: message }));
      return;
    }

    // 归一化写回：Express 4 下 query 为普通属性，Express 5 为 getter，统一用 defineProperty 覆盖
    Object.defineProperty(req, target, { configurable: true, value: result.data });
    next();
  };
}
