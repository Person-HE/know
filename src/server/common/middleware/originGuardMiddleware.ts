// src/server/common/middleware/originGuardMiddleware.ts
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { AuthorizationError } from '../errors/AuthorizationError';
import { ERROR_CODES } from '../errors/errorCodes';
import { logger } from '../logger/logger';

/** 允许的 Origin 白名单 + 实际监听端口，由 bootstrap 在 listen 成功后注入 */
export interface OriginGuardConfig {
  readonly allowedOrigins: readonly string[];
  readonly listenPort: number;
}

/** 拆分 Host 为 hostname/port，兼容 IPv6 字面量 [::1]:port */
function parseHostHeader(host: string): { hostname: string; port: string } | null {
  const idx = host.lastIndexOf(':');
  if (idx < 0) {
    return { hostname: host, port: '' };
  }
  // IPv6 字面量 [::1]:port —— 最后一个冒号在 ] 之后
  if (host.startsWith('[')) {
    const close = host.indexOf(']');
    if (close > -1 && idx > close) {
      return { hostname: host.slice(0, close + 1), port: host.slice(idx + 1) };
    }
    return null;
  }
  return { hostname: host.slice(0, idx), port: host.slice(idx + 1) };
}

/** 是否为四个回环字面量之一 */
function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
}

/**
 * 槽位 3。防 CSRF 与 DNS Rebinding：校验 Origin 白名单 + Host 必须为回环字面量且端口精确匹配。
 * 抛 SYSA001（401）。
 */
export function originGuardMiddleware(config: OriginGuardConfig): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (req.path.startsWith('/internal')) {
      next();
      return;
    }

    const origin = req.headers.origin;
    const host = req.headers.host;

    // Host 校验 —— 防 DNS Rebinding
    if (typeof host !== 'string') {
      next(new AuthorizationError(ERROR_CODES.SYSA001, { reason: 'missing-host' }));
      return;
    }
    const parsed = parseHostHeader(host);
    if (parsed === null || !isLoopbackHostname(parsed.hostname)) {
      logger.warn({ host }, 'DNS Rebinding 尝试被拒绝');
      next(new AuthorizationError(ERROR_CODES.SYSA001, { reason: 'bad-host', host }));
      return;
    }
    if (parsed.port !== String(config.listenPort)) {
      next(new AuthorizationError(ERROR_CODES.SYSA001, { reason: 'bad-port' }));
      return;
    }

    // Origin 校验 —— 防浏览器跨源（CLI / Electron net.request 均不发 Origin）
    if (origin === undefined || origin === 'null') {
      next();
      return;
    }
    if (config.allowedOrigins.includes(origin)) {
      next();
      return;
    }

    // Referer 兜底：部分老浏览器不发 Origin 只发 Referer
    const referer = req.headers.referer;
    if (typeof referer === 'string') {
      try {
        const refOrigin = new URL(referer).origin;
        if (config.allowedOrigins.includes(refOrigin)) {
          next();
          return;
        }
      } catch {
        // 非法 referer 忽略，往下走拒绝
      }
    }

    logger.warn({ origin }, '非法 Origin 被拒绝');
    next(new AuthorizationError(ERROR_CODES.SYSA001, { reason: 'bad-origin', origin }));
  };
}
