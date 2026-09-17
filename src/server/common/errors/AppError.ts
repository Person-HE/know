// src/server/common/errors/AppError.ts
import { ERROR_CODE_META } from './errorCodes';
import type { JsonObject } from '../types/JsonValue';

/**
 * 应用异常基类。所有可预期的业务/系统错误均继承自本类，
 * 由 errorHandlerMiddleware 统一转译为 ApiResponse。
 *
 * 子类必须实现：code / httpStatus / logLevel（从 ERROR_CODE_META 映射，
 * 若该码未在 errorCodes.ts 登记则降级为系统内部错误）。
 */
export abstract class AppError extends Error {
  public abstract readonly code: string;
  public abstract readonly httpStatus: number;
  public abstract readonly logLevel: 'warn' | 'error';
  public readonly userMessage: string;
  public readonly context: JsonObject;

  protected constructor(code: string, context: JsonObject = {}) {
    const meta = ERROR_CODE_META[code];
    super(meta?.userMessage ?? '系统内部错误');
    this.name = new.target.name;
    this.userMessage = meta?.userMessage ?? '系统内部错误';
    this.context = context;
    Error.captureStackTrace(this, new.target);
  }
}
