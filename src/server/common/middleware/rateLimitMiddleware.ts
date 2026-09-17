// src/server/common/middleware/rateLimitMiddleware.ts
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { BusinessError } from '../errors/BusinessError';
import { ERROR_CODES } from '../errors/errorCodes';
import { logger } from '../logger/logger';
import type { CacheService } from '../cache/lruCache';
import { RATE_LIMIT_PER_MINUTE, RATE_LIMIT_BUCKET_MS, RATE_LIMIT_TTL_MS } from '../constants/limits';

/** 限流配置；limitPerMinute 默认 60，exemptPaths 默认含进度轮询路径 */
export interface RateLimitConfig {
  readonly limitPerMinute: number;
  readonly exemptPaths: readonly string[];
}

/** 当前分钟桶编号 */
function minuteBucket(nowMs: number): number {
  return Math.floor(nowMs / RATE_LIMIT_BUCKET_MS);
}

/** 由 method + 路由模板生成限流键（用路由模板而非实际 URL，避免 :id 各自计数） */
function routeKeyOf(method: string, routePath: string): string {
  return `${method}:${routePath}`;
}

/**
 * 槽位 5。本地限流 60 req/min/endpoint，复用 lru-cache 做计数桶。
 * 超限抛 SYSB001（429）。
 */
export function rateLimitMiddleware(
  cache: CacheService,
  config?: Partial<RateLimitConfig>,
): RequestHandler {
  const limit = config?.limitPerMinute ?? RATE_LIMIT_PER_MINUTE;
  const exempt = config?.exemptPaths ?? ['GET:/tasks/:taskId/progress'];

  return (req: Request, res: Response, next: NextFunction): void => {
    const routePath = req.route?.path ?? req.path;
    const routeKey = routeKeyOf(req.method, routePath);

    if (exempt.includes(routeKey)) {
      next();
      return;
    }

    const bucket = minuteBucket(Date.now());
    const key = `ratelimit:${routeKey}:${bucket}`;
    const current = cache.get<number>(key) ?? 0;

    if (current >= limit) {
      logger.warn({ routeKey, current }, '本地限流触发');
      next(new BusinessError(ERROR_CODES.SYSB001, { routeKey, limit }));
      return;
    }

    cache.set(key, current + 1, RATE_LIMIT_TTL_MS);
    res.setHeader('X-KB-RateLimit-Remaining', String(limit - current - 1));
    next();
  };
}
