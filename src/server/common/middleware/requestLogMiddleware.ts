// src/server/common/middleware/requestLogMiddleware.ts
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Logger } from 'pino';
import { redactPath } from '../utils/redact';

/**
 * 槽位 2。生成 requestId、挂载 req.ctx、记录入站/出站（含耗时与状态码）。
 * 不拒绝任何请求，失败也不产生业务错误。
 */
export function requestLogMiddleware(logger: Logger): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const requestId = `req_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const startedAt = Date.now();
    req.ctx = { requestId, startedAt };
    res.setHeader('X-KB-Request-Id', requestId);

    logger.info(
      { requestId, method: req.method, url: redactPath(req.originalUrl), module: 'http' },
      '入站请求',
    );

    res.on('finish', (): void => {
      logger.info(
        {
          requestId,
          method: req.method,
          url: redactPath(req.originalUrl),
          status: res.statusCode,
          costMs: Date.now() - startedAt,
          module: 'http',
        },
        '出站响应',
      );
    });

    next();
  };
}
