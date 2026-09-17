// src/server/common/constants/limits.ts
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

/** API 版本号，恒为 v1（CLI 据此判定兼容） */
export const API_VERSION = 'v1';

/** 读取 package.json.version，失败回落 '1.0.0' */
export function getAppVersion(): string {
  try {
    const pkgPath = path.resolve(__dirname, '..', '..', '..', '..', 'package.json');
    const raw = fs.readFileSync(pkgPath, 'utf8');
    const pkg = JSON.parse(raw) as { version?: string };
    return pkg.version ?? '1.0.0';
  } catch {
    return '1.0.0';
  }
}

/** 单文件上限 2GB（风险#1：严禁整体读入内存） */
export const MAX_FILE_SIZE_BYTES = 2 * 1024 * 1024 * 1024;

/** AI 调用超时（NFR 7.1） */
export const AI_TIMEOUT_MS = 180_000;

/** 最大并发耗时任务数（NFR 7.1） */
export const MAX_CONCURRENT_TASKS = 2;

/** 磁盘预警阈值 500MB（NFR 7.1） */
export const DISK_WARN_THRESHOLD_BYTES = 500 * 1024 * 1024;

/** 备份保留版本数（NFR 7.2） */
export const BACKUP_KEEP_VERSIONS = 3;

/** 本地限流 60 req/min/endpoint */
export const RATE_LIMIT_PER_MINUTE = 60;
export const RATE_LIMIT_BUCKET_MS = 60_000;
/** 限流计数 TTL：跨分钟桶自然过期 */
export const RATE_LIMIT_TTL_MS = 70_000;

/** LRU 缓存容量与默认 TTL */
export const CACHE_MAX = 500;
export const CACHE_TTL_MS = 300_000;
export const CACHE_TTL_MAX_MS = 3_600_000;
export const CACHE_MAX_VALUE_BYTES = 256 * 1024;

/** JSON body 解析上限 */
export const JSON_BODY_LIMIT = '2mb';

/** 路径安全约束 */
export const SAFE_PATH_MAX_LENGTH = 260;
export const SAFE_PATH_MAX_DEPTH = 32;

/** 各类缓存 TTL */
export const DISK_CACHE_TTL_MS = 10_000;
export const READONLY_CACHE_TTL_MS = 30_000;

/** disk.warning 事件节流窗口 */
export const EVENT_WARN_THROTTLE_MS = 300_000;

/** 健康检查探测独立超时 */
export const HEALTH_PROBE_TIMEOUT_MS = 2_000;

/** 数据目录（%DATA%） */
export const KB_DATA_DIR: string =
  process.env.KB_DATA_DIR ??
  path.join(
    process.env.APPDATA ?? process.env.LOCALAPPDATA ?? os.homedir(),
    'KnowledgeBase',
  );

/** 任务 checkpoint 目录（%DATA%/tasks） */
export const TASKS_DIR: string = path.join(KB_DATA_DIR, 'tasks');

/** 任务优先级范围（0 最低 ~ 9 最高） */
export const TASK_PRIORITY_MIN = 0;
export const TASK_PRIORITY_MAX = 9;

/** 进度快照文件上限（L-001：单目录 < 10000 × 10KB） */
export const MAX_SNAPSHOT_BYTES = 10 * 1024;

/** 单任务进度记录数上限（超限丢弃最旧） */
export const MAX_TASK_PROGRESS_RECORDS = 10_000;

/** checkpoint 文件格式版本（TSB006：版本不符即拒绝续传） */
export const CHECKPOINT_FORMAT_VERSION = 1;
