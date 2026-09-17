// src/server/common/cache/lruCache.ts
import { LRUCache } from 'lru-cache';
import { ValidationError } from '../errors/ValidationError';
import { ERROR_CODES } from '../errors/errorCodes';
import { logger } from '../logger/logger';
import type { JsonValue } from '../types/JsonValue';
import { CACHE_MAX, CACHE_TTL_MS, CACHE_MAX_VALUE_BYTES } from '../constants/limits';

/** 估算缓存值序列化后字节数，循环引用返回 -1（视为不超限，由调用方保证只存 JsonValue） */
function estimateSize(value: unknown): number {
  try {
    return JSON.stringify(value).length;
  } catch {
    return -1;
  }
}

/**
 * 内部存储值类型。lru-cache 的 V 约束为 `{}`（排斥 null/undefined），
 * 故显式排除 JsonValue 中的 null，并以 object 兜底承载 DiskStatusDto 等无索引签名对象。
 */
type CacheValue = string | number | boolean | object;

/**
 * 进程内 LRU 缓存（非 Redis）。只缓存可重算的派生数据，禁止缓存权威状态。
 * 依赖方向：本类不 import 任何业务模块。
 */
export class CacheService {
  private readonly lru: LRUCache<string, CacheValue>;

  public constructor() {
    this.lru = new LRUCache<string, CacheValue>({
      max: CACHE_MAX,
      ttl: CACHE_TTL_MS,
      updateAgeOnGet: false,
    });
  }

  /** 同步读取；未命中/过期返回 undefined。缓存值为明文（进程内内存，进程退出即失） */
  public get<T extends JsonValue | object>(key: string): T | undefined {
    if (key.length === 0 || key.length > 256) {
      throw new ValidationError(ERROR_CODES.SYSP002, { arg: 'key' });
    }
    return this.lru.get(key) as T | undefined;
  }

  /** 同步写入。ttlMs 默认 5min；对象/数组超 256KB 拒绝（防内存黑洞） */
  public set<T extends JsonValue | object>(key: string, value: T, ttlMs?: number): void {
    if (key.length === 0 || key.length > 256) {
      throw new ValidationError(ERROR_CODES.SYSP002, { arg: 'key' });
    }
    if (ttlMs !== undefined) {
      if (!Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > 3_600_000) {
        throw new ValidationError(ERROR_CODES.SYSP004, { arg: 'ttlMs' });
      }
    }
    if (typeof value === 'object' && value !== null) {
      const size = estimateSize(value);
      if (size > CACHE_MAX_VALUE_BYTES) {
        logger.warn({ key, size }, '缓存条目过大，已拒绝');
        throw new ValidationError(ERROR_CODES.SYSP004, { arg: 'value', reason: '超过 256KB' });
      }
    }
    this.lru.set(key, value as CacheValue, ttlMs === undefined ? undefined : { ttl: ttlMs });
  }

  /** 同步失效指定前缀的全部键；禁止空前缀（避免清空全部） */
  public invalidatePrefix(prefix: string): number {
    if (prefix === '') {
      throw new ValidationError(ERROR_CODES.SYSP002, { arg: 'prefix', reason: '禁止空前缀' });
    }
    if (prefix.length > 256) {
      throw new ValidationError(ERROR_CODES.SYSP002, { arg: 'prefix' });
    }
    const matched: string[] = [];
    for (const k of this.lru.keys()) {
      if (k.startsWith(prefix)) {
        matched.push(k);
      }
    }
    for (const k of matched) {
      this.lru.delete(k);
    }
    if (matched.length > 0) {
      logger.debug({ prefix, count: matched.length }, '缓存前缀失效');
    }
    return matched.length;
  }

  /** 测试与 bootstrap 用：清空全部缓存（非 public API，禁止业务代码调用） */
  public clearAll(): void {
    this.lru.clear();
  }
}

/** 全局唯一缓存单例，供 kbWritableMiddleware 等无参签名模块共享 */
export const cacheService = new CacheService();
