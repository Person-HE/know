// src/server/common/index.ts
/**
 * common 模块对外暴露符号白名单（§1.2）。
 * 其他模块只能从此处 import；私有方法（§8 表中标注 private 者）不在此导出。
 * 依赖方向：本文件是聚合叶子，不反向 import 任何业务模块。
 */

// ── errors ─────────────────────────────────────────────────────────────────
export { AppError } from './errors/AppError';
export { ValidationError } from './errors/ValidationError';
export { AuthorizationError } from './errors/AuthorizationError';
export { BusinessError } from './errors/BusinessError';
export { ExternalFailureError } from './errors/ExternalFailureError';
export {
  ERROR_CODES,
  ERROR_CODE_META,
  type ErrorCode,
  type ErrorCodeMeta,
} from './errors/errorCodes';

// ── types ──────────────────────────────────────────────────────────────────
export { ok, fail, type ApiResponse } from './types/ApiResponse';
export { type JsonValue, type JsonPrimitive, type JsonObject } from './types/JsonValue';
export {
  buildPaginated,
  type Paginated,
  type PaginationQuery,
} from './types/Paginated';
export { okResult, errResult, type Result } from './types/Result';
export { type RequestContext } from './types/RequestContext';
export * from './types/DomainEvents';

// ── constants ──────────────────────────────────────────────────────────────
export {
  API_VERSION,
  getAppVersion,
  MAX_FILE_SIZE_BYTES,
  AI_TIMEOUT_MS,
  MAX_CONCURRENT_TASKS,
  DISK_WARN_THRESHOLD_BYTES,
  BACKUP_KEEP_VERSIONS,
  RATE_LIMIT_PER_MINUTE,
  RATE_LIMIT_BUCKET_MS,
  RATE_LIMIT_TTL_MS,
  CACHE_MAX,
  CACHE_TTL_MS,
  CACHE_TTL_MAX_MS,
  CACHE_MAX_VALUE_BYTES,
  JSON_BODY_LIMIT,
  SAFE_PATH_MAX_LENGTH,
  SAFE_PATH_MAX_DEPTH,
  DISK_CACHE_TTL_MS,
  READONLY_CACHE_TTL_MS,
  EVENT_WARN_THROTTLE_MS,
  HEALTH_PROBE_TIMEOUT_MS,
  KB_DATA_DIR,
  TASKS_DIR,
  TASK_PRIORITY_MIN,
  TASK_PRIORITY_MAX,
  MAX_SNAPSHOT_BYTES,
  MAX_TASK_PROGRESS_RECORDS,
  CHECKPOINT_FORMAT_VERSION,
} from './constants/limits';
export { SETTING_KEYS, type SettingKey, type SettingKeyMeta } from './constants/settingKeys';
export { mimeOf, isPreviewable } from './constants/mimeTypes';

// ── logger ───────────────────────────────────────────────────────────────────
export { logger, childLogger } from './logger/logger';

// ── utils ──────────────────────────────────────────────────────────────────
export { maskSecret, redactPath, redactObject } from './utils/redact';

// ── db ─────────────────────────────────────────────────────────────────────
export { getSequelize, closeSequelize, pingDb } from './db/sequelize';
export { getVectorDb, pingVectorDb } from './db/vectorDb';
export {
  initializeModels,
  runMigrations,
  registerMigration,
  registerModelInitializer,
  type MigrationDef,
  type ModelInitializer,
} from './db/migrator';
export { BaseRepository, toSequelizeFailure } from './db/BaseRepository';

// ── models / repositories ───────────────────────────────────────────────────
export { AppSetting, type SettingValueType, type SettingKeyColumn } from './models/AppSetting';
export {
  AppSettingRepository,
  type AppSettingUpsertInput,
} from './repositories/AppSettingRepository';

// ── middleware ─────────────────────────────────────────────────────────────
export { jsonBodyMiddleware } from './middleware/jsonBodyMiddleware';
export { requestLogMiddleware } from './middleware/requestLogMiddleware';
export { originGuardMiddleware } from './middleware/originGuardMiddleware';
export { localTokenMiddleware } from './middleware/localTokenMiddleware';
export { rateLimitMiddleware } from './middleware/rateLimitMiddleware';
export { validateMiddleware } from './middleware/validateMiddleware';
export { kbWritableMiddleware } from './middleware/kbWritableMiddleware';
export { notFoundMiddleware } from './middleware/notFoundMiddleware';
export { errorHandlerMiddleware } from './middleware/errorHandlerMiddleware';

// ── providers (IoC) ──────────────────────────────────────────────────────────
export type { IKbReadonlyResolver, KbReadonlyState } from './providers/IKbReadonlyResolver';
export type { ITaskStatsProvider, TaskStatsSnapshot } from './providers/ITaskStatsProvider';
export type {
  IImportTaskGateway,
  ImportUnitProgress,
} from './providers/IImportTaskGateway';
export {
  registerKbReadonlyResolver,
  getKbReadonlyResolver,
  registerTaskStatsProvider,
  getTaskStatsProvider,
  registerImportTaskGateway,
  getImportTaskGateway,
} from './providers/registry';

// ── cache ──────────────────────────────────────────────────────────────────
export { CacheService, cacheService } from './cache/lruCache';

// ── crypto / events ──────────────────────────────────────────────────────────
export { HashService } from './crypto/hash';
export { SecretStore } from './crypto/secretStore';
export { EventBus, eventBus } from './events/EventBus';

// ── fs ──────────────────────────────────────────────────────────────────────
export { SafePath } from './fs/safePath';
export {
  BackupService,
  type BackupResult,
  type BackupEntry,
  type RestoreResult,
} from './fs/backupService';
export { DiskGuard } from './fs/diskGuard';

// ── services ────────────────────────────────────────────────────────────────
export { SystemService } from './services/SystemService';

// ── dto ─────────────────────────────────────────────────────────────────────
export {
  type HealthDto,
  type DiskStatusDto,
  type ComponentHealth,
  type OverallHealth,
} from './dto/SystemDto';
export {
  type AppSettingDto,
  toAppSettingDto,
  deserializeByType,
} from './dto/AppSettingDto';
export {
  type UpdateSettingsRequest,
  type UpdateSettingItem,
  type UpdateSettingsRequestParsed,
  updateSettingsRequestSchema,
} from './dto/requests';

// ── controllers / routes ────────────────────────────────────────────────────
export { SystemController } from './controllers/SystemController';
export { buildSystemRouter, buildInternalRouter } from './routes/systemRoutes';
