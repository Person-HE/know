// src/server/app.ts
import express from 'express';
import {
  jsonBodyMiddleware,
  requestLogMiddleware,
  originGuardMiddleware,
  localTokenMiddleware,
  rateLimitMiddleware,
  notFoundMiddleware,
  errorHandlerMiddleware,
  cacheService,
  logger,
} from './common/index';

export interface AppConfig {
  readonly port: number;
  readonly localToken: string;
}

/**
 * Express 实例装配（§2.3 中间件顺序在此固化）。
 * 槽位顺序：json(1) → requestLog(2) → originGuard(3) → localToken(4)
 *          → rateLimit(5) → [validate(6) + kbWritable(7) 挂在业务路由内]
 *          → 业务路由 → notFound(9) → errorHandler(10)
 *
 * 注意：notFound 和 errorHandler 在 bootstrap.ts 中路由挂载完毕后再注册，
 *       以免拦截到尚未挂载的路由。
 */
export function createApp(config: AppConfig): express.Express {
  const app = express();

  // 槽位 1: JSON body 解析
  const [jsonParser, jsonTranslator] = jsonBodyMiddleware();
  app.use(jsonParser);
  app.use(jsonTranslator);

  // 槽位 2: 请求日志
  app.use(requestLogMiddleware(logger));

  // 槽位 3: Origin 守卫
  app.use(originGuardMiddleware({ allowedOrigins: ['app://'], listenPort: config.port }));

  // 槽位 4: LocalToken 校验
  app.use(localTokenMiddleware({ token: config.localToken }));

  // 槽位 5: 限流
  app.use(rateLimitMiddleware(cacheService));

  // 业务路由由 bootstrap.ts 挂载

  return app;
}

/**
 * 注册全局兜底中间件（notFound + errorHandler）。
 * 必须在所有业务路由挂载完毕后调用。
 */
export function mountFallbackHandlers(app: express.Express): void {
  app.use(notFoundMiddleware());
  app.use(errorHandlerMiddleware(logger));
}
