// src/server/common/errors/AuthorizationError.ts
import { AppError } from './AppError';
import { ERROR_CODE_META } from './errorCodes';
import type { JsonObject } from '../types/JsonValue';

/** A 类异常：鉴权/授权失败，HTTP 401/403，日志 warn */
export class AuthorizationError extends AppError {
  public readonly code: string;
  public readonly httpStatus: number;
  public readonly logLevel: 'warn';

  constructor(code: string, context: JsonObject = {}) {
    super(code, context);
    this.code = code;
    this.httpStatus = ERROR_CODE_META[code]?.httpStatus ?? 401;
    this.logLevel = 'warn';
    this.name = 'AuthorizationError';
  }
}
