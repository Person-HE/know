// src/server/common/events/EventBus.ts
import { EventEmitter } from 'node:events';
import { ValidationError } from '../errors/ValidationError';
import { ExternalFailureError } from '../errors/ExternalFailureError';
import { ERROR_CODES } from '../errors/errorCodes';
import { logger } from '../logger/logger';
import { DOMAIN_EVENT_NAMES, type DomainEventMap, type DomainEventName } from '../types/DomainEvents';

/** 领域事件处理器。允许同步或返回 Promise；返回值被忽略 */
export type DomainEventHandler<K extends DomainEventName> = (
  payload: DomainEventMap[K],
) => void | Promise<void>;

/** 退订句柄。调用即移除该订阅，幂等 */
export type Unsubscribe = () => void;

/**
 * 进程内领域事件总线。发布即忘（fire-and-forget），订阅者异常隔离。
 * 依赖方向：本类只认识 common 内定义的事件名与载荷类型，不 import 任何业务模块。
 */
export class EventBus {
  private readonly emitter = new EventEmitter();
  private publishingDepth = 0;

  public constructor() {
    this.emitter.setMaxListeners(32);
  }

  /** 发布事件（同步返回，不等待异步订阅者）。事件名/载荷不合法抛 SYSP004 */
  public publish<K extends DomainEventName>(event: K, payload: DomainEventMap[K]): void {
    if (!DOMAIN_EVENT_NAMES.includes(event)) {
      throw new ValidationError(ERROR_CODES.SYSP004, { arg: 'event', event });
    }
    if (payload === null || typeof payload !== 'object') {
      throw new ValidationError(ERROR_CODES.SYSP004, { arg: 'payload' });
    }

    logger.debug({ module: 'EventBus', event, payloadKeys: Object.keys(payload) }, '发布领域事件');

    const handlers = this.emitter.listeners(event) as Array<
      (p: DomainEventMap[K]) => void | Promise<void>
    >;
    for (const h of handlers) {
      this.publishingDepth++;
      if (this.publishingDepth > 8) {
        this.publishingDepth--;
        throw new ExternalFailureError(ERROR_CODES.SYSF002, { reason: 'event-recursion-depth' });
      }
      try {
        const r = h(payload);
        if (r instanceof Promise) {
          r.catch((err) => logger.error({ err, event }, '异步事件处理器异常'));
        }
      } catch (err) {
        logger.error({ err, event }, '同步事件处理器异常');
      } finally {
        this.publishingDepth--;
      }
    }
  }

  /** 订阅事件，返回幂等退订句柄。事件名非法/handler 非函数抛 SYSP004 */
  public subscribe<K extends DomainEventName>(event: K, handler: DomainEventHandler<K>): Unsubscribe {
    if (!DOMAIN_EVENT_NAMES.includes(event)) {
      throw new ValidationError(ERROR_CODES.SYSP004, { arg: 'event' });
    }
    if (typeof handler !== 'function') {
      throw new ValidationError(ERROR_CODES.SYSP004, { arg: 'handler' });
    }
    if (this.emitter.listenerCount(event) >= 32) {
      logger.warn(
        { event, count: this.emitter.listenerCount(event) },
        '事件监听器数量超过 32，可能存在订阅泄漏',
      );
    }

    this.emitter.on(event, handler as (p: DomainEventMap[K]) => void);
    let removed = false;
    const unsubscribe: Unsubscribe = (): void => {
      if (removed) return;
      removed = true;
      this.emitter.off(event, handler as (p: DomainEventMap[K]) => void);
    };
    return unsubscribe;
  }
}

/** 全局唯一事件总线单例，供各领域模块反向注册订阅 */
export const eventBus = new EventBus();
