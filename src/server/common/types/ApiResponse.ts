// src/server/common/types/ApiResponse.ts

/**
 * 全局统一响应包络。所有 HTTP 端点（含 /internal/*）必须以此结构返回。
 * @template T 成功时的业务数据类型
 */
export interface ApiResponse<T> {
  /** 业务码。成功恒为 "OK"；失败为 ERROR_CODES 中的码值 */
  code: string;
  /** 成功时为业务数据；失败时恒为 null */
  data: T | null;
  /** 人类可读消息。成功为 "success"；失败为用户可见中文提示，禁止含堆栈或绝对路径 */
  message: string;
  /** 请求追踪 ID，与 pino 日志中的 requestId 一致，形如 "req_01J8XXXX" */
  requestId: string;
}

/** 成功响应构造器 */
export function ok<T>(data: T, requestId: string, message = 'success'): ApiResponse<T> {
  return { code: 'OK', data, message, requestId };
}

/** 失败响应构造器。仅供 errorHandlerMiddleware 调用，业务代码禁止直接使用 */
export function fail(code: string, message: string, requestId: string): ApiResponse<never> {
  return { code, data: null, message, requestId };
}
