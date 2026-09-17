// src/server/common/middleware/errorHandlerMiddleware.ts
import type { ErrorRequestHandler, NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';
import { AppError } from '../errors/AppError';
import { ExternalFailureError } from '../errors/ExternalFailureError';
import { ERROR_CODES } from '../errors/errorCodes';
import { fail } from '../types/ApiResponse';
import { redactPath, redactObject } from '../utils/redact';

/** 字符串截断并附长度标注（脱敏 D3 同源思路，用于原始错误 message 入日志 context） */
function truncate(s: string, max: number): string {
  if (s.length <= max) {
    return s;
  }
  return `${s.slice(0, max)}…(len=${s.length})`;
}

/**
 * 槽位 10（必须是最后一个 app.use）。全局错误兜底：
 * 类型判别 → 分级日志（脱敏）→ 统一 ApiResponse 输出。
 * 非 AppError 一律包装为 SYSF002，原始 message 只进日志 context，绝不进响应。
 */
export function errorHandlerMiddleware(logger: Logger): ErrorRequestHandler {
  return (err: Error, req: Request, res: Response, _next: NextFunction): void => {
    const requestId = req.ctx?.requestId ?? 'req_unknown';

    let appErr: AppError;
    if (err instanceof AppError) {
      appErr = err;
    } else {
      appErr = new ExternalFailureError(ERROR_CODES.SYSF002, {
        originalName: err.name,
        originalMessage: truncate(err.message, 200),
        originalStack: truncate(err.stack ?? '', 1500),
      });
    }

    // 响应头已发送保护：仅能在流式响应中出现，转交默认处理器并记 error
    if (res.headersSent) {
      logger.error({ requestId, code: appErr.code }, '响应头已发送，无法改写统一错误体');
      _next(appErr);
      return;
    }

    const logPayload = {
      requestId,
      code: appErr.code,
      method: req.method,
      url: redactPath(req.originalUrl),
      status: appErr.httpStatus,
      context: redactObject(appErr.context ?? {}),
      stack: appErr.logLevel === 'error' ? appErr.stack : undefined,
    };

    if (appErr.logLevel === 'error') {
      logger.error(logPayload, appErr.userMessage);
    } else {
      logger.warn(logPayload, appErr.userMessage);
    }

    res.status(appErr.httpStatus).json(fail(appErr.code, appErr.userMessage, requestId));
  };
}
