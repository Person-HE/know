// src/server/common/fs/diskGuard.ts
import fs from 'node:fs';
import path from 'node:path';
import { ValidationError } from '../errors/ValidationError';
import { BusinessError } from '../errors/BusinessError';
import { ExternalFailureError } from '../errors/ExternalFailureError';
import { ERROR_CODES } from '../errors/errorCodes';
import { logger } from '../logger/logger';
import { redactPath } from '../utils/redact';
import type { CacheService } from '../cache/lruCache';
import type { EventBus } from '../events/EventBus';
import { SecretStore } from '../crypto/secretStore';
import type { DiskStatusDto } from '../dto/SystemDto';
import {
  DISK_WARN_THRESHOLD_BYTES,
  DISK_CACHE_TTL_MS,
  EVENT_WARN_THROTTLE_MS,
  MAX_FILE_SIZE_BYTES,
} from '../constants/limits';

/**
 * 磁盘空间探活与写前预检。NFR 7.1「剩余 < 500MB 弹预警条」。
 * checkFreeSpace 只报告（10s 缓存 + disk.warning 节流），assertWritable 才阻断。
 */
export class DiskGuard {
  /** disk.warning 节流时间戳（≥ 5 分钟一次） */
  private lastWarnAt = 0;

  public constructor(
    private readonly secretStore: SecretStore,
    cache?: CacheService,
    eventBus?: EventBus,
  ) {
    this._cache = cache;
    this._eventBus = eventBus;
  }

  private get cache(): CacheService {
    if (!this._cache) {
      const { cacheService } = require('../cache/lruCache') as typeof import('../cache/lruCache');
      this._cache = cacheService;
    }
    return this._cache;
  }

  private get eventBus(): EventBus {
    if (!this._eventBus) {
      const { eventBus } = require('../events/EventBus') as typeof import('../events/EventBus');
      this._eventBus = eventBus;
    }
    return this._eventBus;
  }

  private _cache: CacheService | undefined;
  private _eventBus: EventBus | undefined;

  // ── public 方法 ──────────────────────────────────────────────────────────

  /** §4.8 探测数据目录所在卷剩余空间，返回 DiskStatusDto。statfs 失败抛 SYSF008，不伪造数据 */
  public async checkFreeSpace(dataDir: string): Promise<DiskStatusDto> {
    if (typeof dataDir !== 'string' || dataDir.length === 0 || !path.isAbsolute(dataDir)) {
      throw new ValidationError(ERROR_CODES.SYSP002, { arg: 'dataDir' });
    }
    const resolved = path.resolve(dataDir);
    const cached = this.cache.get<DiskStatusDto>(`disk:${resolved}`);
    if (cached !== undefined) {
      return cached;
    }

    const probeDir = await this.resolveExistingAncestor(resolved);
    if (probeDir === null) {
      throw new BusinessError(ERROR_CODES.SYSB405, { path: redactPath(resolved) });
    }

    let stats: fs.StatsFs;
    try {
      stats = await fs.promises.statfs(probeDir);
    } catch (err) {
      logger.error({ err, path: redactPath(probeDir) }, '磁盘空间探测失败');
      throw new ExternalFailureError(ERROR_CODES.SYSF008, { path: redactPath(probeDir) });
    }

    const totalBytes = Number(stats.blocks) * Number(stats.bsize);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const usedPercent = totalBytes === 0 ? 0 : Math.round((usedBytes / totalBytes) * 10000) / 100;

    const thresholdBytes = await this.resolveThreshold();
    const warning = freeBytes < thresholdBytes;

    const dto: DiskStatusDto = {
      dataDir: redactPath(resolved),
      totalBytes,
      freeBytes,
      usedBytes,
      usedPercent,
      thresholdBytes,
      warning,
      warningMessage: warning ? '磁盘空间不足，请清理草稿或迁移知识库' : '',
      checkedAt: new Date().toISOString(),
    };

    this.cache.set(`disk:${resolved}`, dto, DISK_CACHE_TTL_MS);
    if (warning && Date.now() - this.lastWarnAt >= EVENT_WARN_THROTTLE_MS) {
      this.lastWarnAt = Date.now();
      this.eventBus.publish('disk.warning', {
        dataDir: dto.dataDir,
        freeBytes,
        thresholdBytes,
        occurredAt: dto.checkedAt,
      });
      logger.warn({ module: 'DiskGuard', freeBytes, thresholdBytes }, '磁盘空间不足预警');
    }
    return dto;
  }

  /** §4.9 写前预检：写后剩余必须 ≥ 阈值。失败抛 SYSB002 */
  public async assertWritable(dataDir: string, requiredBytes: number): Promise<void> {
    if (typeof dataDir !== 'string' || dataDir.length === 0 || !path.isAbsolute(dataDir)) {
      throw new ValidationError(ERROR_CODES.SYSP002, { arg: 'dataDir' });
    }
    if (
      !Number.isInteger(requiredBytes) ||
      requiredBytes < 0 ||
      requiredBytes > MAX_FILE_SIZE_BYTES
    ) {
      throw new ValidationError(ERROR_CODES.SYSP004, { arg: 'requiredBytes' });
    }

    const status = await this.checkFreeSpace(dataDir);
    const remainAfterWrite = status.freeBytes - requiredBytes;
    if (remainAfterWrite < status.thresholdBytes) {
      logger.warn(
        { module: 'DiskGuard', free: status.freeBytes, required: requiredBytes, threshold: status.thresholdBytes },
        '磁盘空间不足，写操作被拒绝',
      );
      throw new BusinessError(ERROR_CODES.SYSB002, {
        freeBytes: status.freeBytes,
        requiredBytes,
        thresholdBytes: status.thresholdBytes,
        dataDir: status.dataDir,
      });
    }
  }

  // ── private 方法 ─────────────────────────────────────────────────────────

  /** §8 #15 向上回溯最多 8 层，找到第一个存在的目录；全部不存在返回 null */
  private async resolveExistingAncestor(absDir: string): Promise<string | null> {
    let probe = absDir;
    for (let depth = 0; depth < 8; depth++) {
      try {
        const st = await fs.promises.stat(probe);
        if (st.isDirectory()) return probe;
      } catch {
        // 继续向上
      }
      const parent = path.dirname(probe);
      if (parent === probe) return null;
      probe = parent;
    }
    return null;
  }

  /** §8 #16 读 app.diskWarnThresholdBytes 配置，失败回落常量 */
  private async resolveThreshold(): Promise<number> {
    try {
      const raw = await this.secretStore.getSecret('app.diskWarnThresholdBytes');
      if (raw !== null) {
        const n = Number(raw);
        if (Number.isFinite(n)) return n;
      }
    } catch (err) {
      logger.warn({ err }, '读取磁盘预警阈值配置失败，回落常量');
    }
    return DISK_WARN_THRESHOLD_BYTES;
  }
}
