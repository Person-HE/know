// src/server/common/middleware/kbWritableMiddleware.ts
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ValidationError } from '../errors/ValidationError';
import { AuthorizationError } from '../errors/AuthorizationError';
import { BusinessError } from '../errors/BusinessError';
import { ExternalFailureError } from '../errors/ExternalFailureError';
import { ERROR_CODES } from '../errors/errorCodes';
import { logger } from '../logger/logger';
import { redactPath } from '../utils/redact';
import { cacheService } from '../cache/lruCache';
import { READONLY_CACHE_TTL_MS } from '../constants/limits';
import { getKbReadonlyResolver } from '../providers/registry';

/** 从请求中提取 kbId 的位置与字段名 */
export interface KbWritableConfig {
  /** 提取来源，默认 'params' */
  readonly source: 'params' | 'body';
  /** 字段名，默认 'kbId' */
  readonly field: string;
}

/**
 * 槽位 7。只读知识库绝对隔离（F-014 / US-08）：拦截对只读库的写操作，抛 KBA001（403）。
 * 通过 IKbReadonlyResolver 依赖倒置取只读态，common 不 import kb-doc。
 * 解析器缺失时 fail-closed 拒绝写操作（SYSF002）。
 */
export function kbWritableMiddleware(config?: Partial<KbWritableConfig>): RequestHandler {
  const source = config?.source ?? 'params';
  const field = config?.field ?? 'kbId';

  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const bag = (req as unknown as Record<string, unknown>)[source];
    const kbIdRaw =
      bag !== null && typeof bag === 'object'
        ? (bag as Record<string, unknown>)[field]
        : undefined;

    if (typeof kbIdRaw !== 'string' || kbIdRaw.length === 0) {
      next(new ValidationError(ERROR_CODES.KBP001, { field }));
      return;
    }
    const kbId = kbIdRaw;

    // 缓存查询（30s TTL，消除瞬时切换窗口）
    const cacheKey = `kb:readonly:${kbId}`;
    const cached = cacheService.get<boolean>(cacheKey);
    if (cached !== undefined) {
      if (cached === true) {
        logger.warn(
          { requestId: req.ctx.requestId, kbId, url: redactPath(req.originalUrl) },
          '只读知识库写操作被拦截',
        );
        next(new AuthorizationError(ERROR_CODES.KBA001, { kbId }));
      } else {
        req.ctx.kbId = kbId;
        next();
      }
      return;
    }

    const resolver = getKbReadonlyResolver();
    if (resolver === null) {
      logger.error({ kbId }, 'IKbReadonlyResolver 未注册，写操作 fail-closed 拒绝');
      next(new ExternalFailureError(ERROR_CODES.SYSF002, { reason: 'IKbReadonlyResolver 未注册' }));
      return;
    }

    try {
      const state = await resolver.getReadonlyState(kbId);
      if (!state.exists) {
        next(new BusinessError(ERROR_CODES.KBB404, { kbId }));
        return;
      }
      cacheService.set(cacheKey, state.isReadonly, READONLY_CACHE_TTL_MS);
      if (state.isReadonly) {
        logger.warn(
          { requestId: req.ctx.requestId, kbId, url: redactPath(req.originalUrl) },
          '只读知识库写操作被拦截',
        );
        next(new AuthorizationError(ERROR_CODES.KBA001, { kbId }));
        return;
      }
      req.ctx.kbId = kbId;
      next();
    } catch (err) {
      logger.error({ kbId, err }, '只读态解析异常，fail-closed 拒绝写操作');
      next(
        new ExternalFailureError(ERROR_CODES.SYSF002, {
          reason: 'resolver-error',
          detail: err instanceof Error ? err.message : 'unknown',
        }),
      );
    }
  };
}
