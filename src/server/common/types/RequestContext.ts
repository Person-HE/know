// src/server/common/types/RequestContext.ts
import type { JsonValue } from './JsonValue';

/**
 * 请求上下文。由 requestLogMiddleware 注入 req.ctx，
 * kbWritableMiddleware 在拦截通过后补充 ctx.kbId。
 */
export interface RequestContext {
  /** 请求追踪 ID，形如 req_01J8XXXX */
  requestId: string;
  /** 入站时间戳（ms） */
  startedAt: number;
  /** 当前请求关联的知识库 ID（仅写路由经 kbWritableMiddleware 后存在） */
  kbId?: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** 由 common 中间件注入的请求上下文，禁止在业务层手工构造 */
      ctx: RequestContext;
    }
  }
}

// 让 JsonValue 在本模块被引用，避免某些打包器误报未使用导出
export type _UnusedKeep = JsonValue;
