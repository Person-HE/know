// src/server/common/errors/ValidationError.ts
import { AppError } from './AppError';
import { ERROR_CODE_META } from './errorCodes';
import type { JsonObject } from '../types/JsonValue';

/** P 类异常：参数校验失败，HTTP 400，日志 warn */
export class ValidationError extends AppError {
  public readonly code: string;
  public readonly httpStatus: number;
  public readonly logLevel: 'warn';

  constructor(code: string, context: JsonObject = {}) {
    super(code, context);
    this.code = code;
    this.httpStatus = ERROR_CODE_META[code]?.httpStatus ?? 400;
    this.logLevel = 'warn';
    this.name = 'ValidationError';
  }
}
