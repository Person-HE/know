// src/server/common/middleware/jsonBodyMiddleware.ts
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import { ValidationError } from '../errors/ValidationError';
import { ERROR_CODES } from '../errors/errorCodes';
import { JSON_BODY_LIMIT } from '../constants/limits';

/**
 * 槽位 1。封装 express.json 并统一转译 body-parser 原生错误为 SYSP001。
 * 返回 [解析器, 错误翻译器] 两段，按 app.ts 顺序挂载。
 */
export function jsonBodyMiddleware(): [RequestHandler, ErrorRequestHandler] {
  const parser: RequestHandler = express.json({ limit: JSON_BODY_LIMIT, strict: true });
  const translator: ErrorRequestHandler = (err, _req, _res, next): void => {
    const type = (err as { type?: string }).type;
    if (err instanceof SyntaxError || type === 'entity.too.large') {
      next(new ValidationError(ERROR_CODES.SYSP001, { type: type ?? 'syntax' }));
      return;
    }
    next(err);
  };
  return [parser, translator];
}
