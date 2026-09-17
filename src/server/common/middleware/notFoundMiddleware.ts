// src/server/common/middleware/notFoundMiddleware.ts
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { BusinessError } from '../errors/BusinessError';
import { ERROR_CODES } from '../errors/errorCodes';
import { redactPath } from '../utils/redact';

/**
 * 槽位 9。所有 Router 均未匹配时，产生统一的 SYSB404。
 * 不直接响应，交由 errorHandlerMiddleware 走统一错误通道。
 */
export function notFoundMiddleware(): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    next(
      new BusinessError(ERROR_CODES.SYSB404, {
        method: req.method,
        url: redactPath(req.originalUrl),
      }),
    );
  };
}
