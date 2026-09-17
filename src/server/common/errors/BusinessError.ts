// src/server/common/errors/BusinessError.ts
import { AppError } from './AppError';
import { ERROR_CODE_META } from './errorCodes';
import type { JsonObject } from '../types/JsonValue';

/** B 类异常：业务规则冲突，HTTP 404/409/422/429，日志 warn */
export class BusinessError extends AppError {
  public readonly code: string;
  public readonly httpStatus: number;
  public readonly logLevel: 'warn';

  constructor(code: string, context: JsonObject = {}) {
    super(code, context);
    this.code = code;
    this.httpStatus = ERROR_CODE_META[code]?.httpStatus ?? 422;
    this.logLevel = 'warn';
    this.name = 'BusinessError';
  }
}
