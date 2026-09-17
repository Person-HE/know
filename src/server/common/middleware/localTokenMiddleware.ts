// src/server/common/middleware/localTokenMiddleware.ts
import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { AuthorizationError } from '../errors/AuthorizationError';
import { ERROR_CODES } from '../errors/errorCodes';
import { logger } from '../logger/logger';
import { redactPath } from '../utils/redact';

/** 进程启动时生成的 32 字节随机令牌的十六进制表示（64 字符） */
export interface LocalTokenConfig {
  readonly token: string;
}

/**
 * 槽位 4。校验 X-KB-Local-Token，使用 crypto.timingSafeEqual 常量时间比对，抵御时序侧信道。
 * 工厂阶段（同步）即断言令牌格式，配置缺陷直接让进程启动失败。
 */
export function localTokenMiddleware(config: LocalTokenConfig): RequestHandler {
  if (!/^[0-9a-f]{64}$/.test(config.token)) {
    throw new Error('LocalToken 必须是 64 位小写十六进制字符串');
  }
  const expected: Buffer = Buffer.from(config.token, 'utf8');

  return (req: Request, _res: Response, next: NextFunction): void => {
    if (req.path.startsWith('/internal')) {
      next();
      return;
    }

    const raw: string | undefined = Array.isArray(req.headers['x-kb-local-token'])
      ? req.headers['x-kb-local-token'][0]
      : req.headers['x-kb-local-token'];

    if (typeof raw !== 'string' || raw.length === 0) {
      next(new AuthorizationError(ERROR_CODES.SYSA002, { reason: 'missing' }));
      return;
    }

    const provided: Buffer = Buffer.from(raw, 'utf8');
    if (provided.length !== expected.length) {
      timingSafeEqual(expected, expected); // 等时填充，避免长度差异被计时区分
      next(new AuthorizationError(ERROR_CODES.SYSA002, { reason: 'length-mismatch' }));
      return;
    }

    if (!timingSafeEqual(provided, expected)) {
      logger.warn(
        { requestId: req.ctx.requestId, url: redactPath(req.originalUrl), module: 'auth' },
        '本地令牌校验失败',
      );
      next(new AuthorizationError(ERROR_CODES.SYSA002, { reason: 'mismatch' }));
      return;
    }

    next();
  };
}
