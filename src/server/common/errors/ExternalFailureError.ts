// src/server/common/errors/ExternalFailureError.ts
import { AppError } from './AppError';
import { ERROR_CODE_META } from './errorCodes';
import type { JsonObject } from '../types/JsonValue';

/** F 类异常：外部/系统故障，HTTP 500/502/504，日志 error */
export class ExternalFailureError extends AppError {
  public readonly code: string;
  public readonly httpStatus: number;
  public readonly logLevel: 'error';

  constructor(code: string, context: JsonObject = {}) {
    super(code, context);
    this.code = code;
    this.httpStatus = ERROR_CODE_META[code]?.httpStatus ?? 500;
    this.logLevel = 'error';
    this.name = 'ExternalFailureError';
  }
}
