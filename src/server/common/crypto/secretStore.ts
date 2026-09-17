// src/server/common/crypto/secretStore.ts
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import type { WinDpapi } from '../types/win-dpapi';
import { AppSettingRepository } from '../repositories/AppSettingRepository';
import type { CacheService } from '../cache/lruCache';
import type { EventBus } from '../events/EventBus';
import { SETTING_KEYS, type SettingKey, type SettingKeyMeta } from '../constants/settingKeys';
import { KB_DATA_DIR } from '../constants/limits';
import { ValidationError } from '../errors/ValidationError';
import { ExternalFailureError } from '../errors/ExternalFailureError';
import { ERROR_CODES } from '../errors/errorCodes';
import { logger } from '../logger/logger';
import { toAppSettingDto, type AppSettingDto } from '../dto/AppSettingDto';
import type { AppSetting } from '../models/AppSetting';
import type { UpdateSettingItem } from '../dto/requests';

/** 缓存 null 哨兵：明文未配置时在 LRU 中显式存 '\u0000NULL'，区分"未命中"与"配置为 null" */
const CACHE_NULL_SENTINEL = '\u0000NULL';

/** DPAPI 附加熵（非密钥，仅增加跨进程导出难度；安全来自 CurrentUser 作用域 + OS 凭据） */
const DP_API_ENTROPY: Buffer = Buffer.from('kb-tool-config-dek-entropy-v1', 'utf8');

/** 懒加载 node-win-dpapi（可选原生依赖，非 Windows / 未安装时抛 SYSF004） */
function loadWinDpapi(): WinDpapi {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('node-win-dpapi') as WinDpapi;
    return mod;
  } catch (err) {
    throw new ExternalFailureError(ERROR_CODES.SYSF004, {
      reason: `node-win-dpapi 不可用：${err instanceof Error ? err.message : 'unknown'}`,
    });
  }
}

/**
 * 配置项存储门面。负责 API Key 等敏感项的 AES-256-GCM 加密落库、
 * DPAPI 包裹的主密钥（DEK）保护、明文缓存与脱敏读取。
 * 依赖：AppSettingRepository（落库）、CacheService（明文缓存）、EventBus（配置变更）。
 */
export class SecretStore {
  /** 进程内存中的 DEK 缓存（不进 LRU、不落日志） */
  private dek: Buffer | null = null;
  private readonly configEncPath: string;

  public constructor(
    private readonly settingRepo: AppSettingRepository,
    dataDir: string = KB_DATA_DIR,
    cache?: CacheService,
    eventBus?: EventBus,
  ) {
    this.configEncPath = path.join(dataDir, 'config.enc');
    this._cache = cache;
    this._eventBus = eventBus;
  }

  private get cache(): CacheService {
    if (!this._cache) {
      // Lazy import to break CJS circular dependency
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { cacheService } = require('../cache/lruCache') as typeof import('../cache/lruCache');
      this._cache = cacheService;
    }
    return this._cache;
  }

  private get eventBus(): EventBus {
    if (!this._eventBus) {
      // Lazy import to break CJS circular dependency
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { eventBus } = require('../events/EventBus') as typeof import('../events/EventBus');
      this._eventBus = eventBus;
    }
    return this._eventBus;
  }

  private _cache: CacheService | undefined;
  private _eventBus: EventBus | undefined;

  // ── public 方法 ──────────────────────────────────────────────────────────

  /** §4.1 写入（覆盖）一项配置，敏感项加密。返回 void 杜绝调用方回显明文 */
  public async setSecret(key: SettingKey, plainValue: string | number | boolean): Promise<void> {
    this.assertSettingKey(key);
    const meta = SETTING_KEYS[key] as SettingKeyMeta;
    this.assertSettingValue(key, plainValue);
    const serialized = String(plainValue);

    const dek = await this.ensureMasterKey();
    const { valueEnc, iv, authTag } = this.encryptValue(dek, key, serialized);

    await this.settingRepo.upsertSetting({
      key,
      valueEnc,
      iv,
      authTag,
      isSecret: meta.isSecret,
      valueType: meta.type,
      description: meta.description,
    });

    this.cache.invalidatePrefix('setting:');
    this.eventBus.publish('setting.changed', {
      key,
      isSecret: meta.isSecret,
      changedAt: new Date().toISOString(),
    });
    logger.info({ module: 'SecretStore', key, isSecret: meta.isSecret }, '配置项已更新');
  }

  /** §4.2 读取明文（系统唯一明文出口）。Service 层内部使用，禁止进入 DTO/日志/异常 */
  public async getSecret(key: SettingKey): Promise<string | null> {
    this.assertSettingKey(key);
    const cached = this.cache.get<string>(`setting:${key}`);
    if (cached !== undefined) {
      return cached === CACHE_NULL_SENTINEL ? null : cached;
    }

    const row = await this.settingRepo.findByKey(key);
    if (row === null) {
      const def = SETTING_KEYS[key].defaultValue;
      const result = def === null ? null : String(def);
      this.cache.set(`setting:${key}`, result ?? CACHE_NULL_SENTINEL);
      return result;
    }

    const plain = await this.decryptRow(row);
    this.cache.set(`setting:${key}`, plain);
    return plain;
  }

  /** §4.3 删除一项配置（幂等）。返回是否真实删除了 1 行 */
  public async deleteSecret(key: SettingKey): Promise<boolean> {
    this.assertSettingKey(key);
    const affected = await this.settingRepo.deleteByKey(key);
    this.cache.invalidatePrefix('setting:');
    if (affected > 0) {
      this.eventBus.publish('setting.changed', {
        key,
        isSecret: SETTING_KEYS[key].isSecret,
        changedAt: new Date().toISOString(),
      });
      logger.info({ module: 'SecretStore', key, deleted: true }, '配置项已删除');
    }
    return affected > 0;
  }

  /** §4.4 返回全量脱敏配置（唯一对 HTTP 暴露配置的方法）。单项解密失败降级不整体失败 */
  public async getMaskedSettings(): Promise<AppSettingDto[]> {
    const rows = await this.settingRepo.findAllOrdered();
    const rowMap = new Map<string, AppSetting>(rows.map((r) => [r.key, r]));
    const result: AppSettingDto[] = [];

    for (const key of (Object.keys(SETTING_KEYS).sort() as SettingKey[])) {
      const meta = SETTING_KEYS[key] as SettingKeyMeta;
      const row = rowMap.get(key) ?? null;
      if (row === null) {
        result.push(
          toAppSettingDto({ key, plain: null, isConfigured: false, meta, updatedAt: null }),
        );
        continue;
      }
      let plain: string;
      try {
        plain = await this.decryptRow(row);
      } catch {
        result.push({
          key,
          value: null,
          valueType: meta.type,
          isSecret: meta.isSecret,
          isConfigured: true,
          description: `${meta.description}（解密失败，请重新配置）`,
          updatedAt: row.updatedAt.toISOString(),
        });
        logger.error({ module: 'SecretStore', key }, '配置解密失败');
        continue;
      }
      result.push(
        toAppSettingDto({
          key,
          plain,
          isConfigured: true,
          meta,
          updatedAt: row.updatedAt.toISOString(),
        }),
      );
    }
    return result;
  }

  /** §8 #8 门面：串行遍历 items，null 调 deleteSecret 否则 setSecret（供 Controller 零业务分支） */
  public async applySettings(items: readonly UpdateSettingItem[]): Promise<void> {
    for (const item of items) {
      if (item.value === null) {
        await this.deleteSecret(item.key);
      } else {
        await this.setSecret(item.key, item.value);
      }
    }
  }

  // ── private 方法 ─────────────────────────────────────────────────────────

  /** §8 #1 读取或首次生成 DEK：存在 config.enc 则 DPAPI 解包，否则随机生成并原子写盘 */
  private async ensureMasterKey(): Promise<Buffer> {
    if (this.dek !== null) {
      return this.dek;
    }
    const dpapi = loadWinDpapi();
    if (fs.existsSync(this.configEncPath)) {
      let wrapped: Buffer;
      try {
        const raw = fs.readFileSync(this.configEncPath);
        wrapped = dpapi.unprotectData(raw, DP_API_ENTROPY, 'CurrentUser');
      } catch (err) {
        throw new ExternalFailureError(ERROR_CODES.SYSF004, {
          reason: err instanceof Error ? err.message : 'config.enc 解包失败',
        });
      }
      this.dek = wrapped;
      return wrapped;
    }
    const fresh = crypto.randomBytes(32);
    let protectedBuf: Buffer;
    try {
      protectedBuf = dpapi.protectData(fresh, DP_API_ENTROPY, 'CurrentUser');
    } catch (err) {
      throw new ExternalFailureError(ERROR_CODES.SYSF004, {
        reason: err instanceof Error ? err.message : 'config.enc 包裹失败',
      });
    }
    await this.atomicWriteFile(this.configEncPath, protectedBuf, 0o600);
    this.dek = fresh;
    return fresh;
  }

  /** §8 #2 AES-256-GCM 加密，返回三元组（IV 每次重新随机） */
  private encryptValue(
    dek: Buffer,
    key: string,
    plain: string,
  ): { valueEnc: string; iv: string; authTag: string } {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', dek, iv);
    cipher.setAAD(Buffer.from(key, 'utf8'));
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      valueEnc: enc.toString('base64'),
      iv: iv.toString('base64'),
      authTag: tag.toString('base64'),
    };
  }

  /** §8 #3 对一行 AppSetting 解密为明文，authTag 校验失败抛 SYSF005 */
  private async decryptRow(row: AppSetting): Promise<string> {
    const dek = await this.ensureMasterKey();
    try {
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        dek,
        Buffer.from(row.iv, 'base64'),
      );
      decipher.setAAD(Buffer.from(row.key, 'utf8'));
      decipher.setAuthTag(Buffer.from(row.authTag, 'base64'));
      const plain = Buffer.concat([
        decipher.update(Buffer.from(row.valueEnc, 'base64')),
        decipher.final(),
      ]).toString('utf8');
      return plain;
    } catch (err) {
      logger.error({ module: 'SecretStore', key: row.key }, '配置解密失败，可能被篡改');
      throw new ExternalFailureError(ERROR_CODES.SYSF005, { key: row.key, reason: 'authTag 校验失败' });
    }
  }

  /** §8 #5 断言 key 命中白名单，否则抛 SYSP003 */
  private assertSettingKey(key: string): asserts key is SettingKey {
    if (!(key in SETTING_KEYS)) {
      throw new ValidationError(ERROR_CODES.SYSP003, { key });
    }
  }

  /** §8 #6 按白名单元数据校验类型/区间/枚举/正则，否则抛 SYSP004 */
  private assertSettingValue(key: SettingKey, value: string | number | boolean): void {
    const meta = SETTING_KEYS[key] as SettingKeyMeta;
    if (meta.type === 'number' && typeof value !== 'number') {
      throw new ValidationError(ERROR_CODES.SYSP004, { key, expected: meta.type });
    }
    if (meta.type === 'boolean' && typeof value !== 'boolean') {
      throw new ValidationError(ERROR_CODES.SYSP004, { key, expected: meta.type });
    }
    if ((meta.type === 'string' || meta.type === 'json') && typeof value !== 'string') {
      throw new ValidationError(ERROR_CODES.SYSP004, { key, expected: meta.type });
    }
    if (typeof value === 'number') {
      if (meta.min !== undefined && value < meta.min) {
        throw new ValidationError(ERROR_CODES.SYSP004, { key, reason: `不得小于 ${meta.min}` });
      }
      if (meta.max !== undefined && value > meta.max) {
        throw new ValidationError(ERROR_CODES.SYSP004, { key, reason: `不得大于 ${meta.max}` });
      }
    }
    if (typeof value === 'string') {
      if (meta.enumValues !== undefined && !meta.enumValues.includes(value)) {
        throw new ValidationError(ERROR_CODES.SYSP004, { key, reason: `取值必须为 ${meta.enumValues.join(' / ')}` });
      }
      if (meta.pattern !== undefined && !meta.pattern.test(value)) {
        throw new ValidationError(ERROR_CODES.SYSP004, { key, reason: '格式不正确' });
      }
      if (meta.isSecret && value.length === 0) {
        throw new ValidationError(ERROR_CODES.SYSP004, { key, reason: '不允许为空串' });
      }
    }
  }

  /** §8 #7 原子写：写 .tmp → fsync → rename */
  private async atomicWriteFile(absPath: string, data: Buffer, mode: number): Promise<void> {
    const tmp = `${absPath}.tmp`;
    await fs.promises.writeFile(tmp, data, { mode });
    // Windows 下 fsync 要求句柄具备写权限；只读 'r' 句柄调用 fd.sync() 会抛 EPERM
    const fd = await fs.promises.open(tmp, 'r+');
    try {
      await fd.sync();
    } finally {
      await fd.close();
    }
    await fs.promises.rename(tmp, absPath);
  }
}
