// src/server/common/services/SystemService.ts
import { pingDb } from '../db/sequelize';
import { pingVectorDb } from '../db/vectorDb';
import { DiskGuard } from '../fs/diskGuard';
import { getTaskStatsProvider } from '../providers/registry';
import type { TaskStatsSnapshot } from '../providers/ITaskStatsProvider';
import { logger } from '../logger/logger';
import { KB_DATA_DIR, API_VERSION, getAppVersion } from '../constants/limits';
import type { HealthDto, ComponentHealth, OverallHealth } from '../dto/SystemDto';

/**
 * 系统健康检查聚合服务。永不抛业务异常（编程错误除外），所有探测失败体现为字段值。
 * HTTP 状态码恒 200（GET /internal/health）。
 */
export class SystemService {
  /** 应用版本（构建期注入 package.json），只读一次 */
  private readonly appVersion: string = getAppVersion();

  public constructor(
    private readonly dataDir: string = KB_DATA_DIR,
    private readonly diskGuard: DiskGuard | null = null,
  ) {}

  /** §4.12 聚合 db / vectorDb / disk / task 四项探测，返回 HealthDto */
  public async getHealth(): Promise<HealthDto> {
    const started = Date.now();

    const [dbRes, vecRes, diskRes] = await Promise.allSettled([
      this.withTimeout(pingDb(), 2000),
      this.withTimeout(pingVectorDb(), 2000),
      this.diskGuard !== null
        ? this.diskGuard.checkFreeSpace(this.dataDir)
        : Promise.reject(new Error('diskGuard 未注入')),
    ]);

    const db: ComponentHealth = this.mapProbe(dbRes);
    const vectorDb: ComponentHealth = this.mapProbe(vecRes);

    let diskFreeBytes: number;
    let diskWarning: boolean;
    if (diskRes.status === 'fulfilled') {
      diskFreeBytes = diskRes.value.freeBytes;
      diskWarning = diskRes.value.warning;
    } else {
      diskFreeBytes = -1;
      diskWarning = false;
      logger.warn({ err: diskRes.reason }, '磁盘探测失败，降级为 -1');
    }

    const stats: TaskStatsSnapshot = this.safeTaskStats();

    const status: OverallHealth =
      db === 'down' || vectorDb === 'down'
        ? 'down'
        : db === 'degraded' || vectorDb === 'degraded'
          ? 'degraded'
          : 'ok';

    const dto: HealthDto = {
      status,
      apiVersion: API_VERSION,
      appVersion: this.appVersion,
      db,
      vectorDb,
      diskFreeBytes,
      diskWarning,
      runningTasks: stats.running,
      queuedTasks: stats.queued,
      uptimeSeconds: Math.floor(process.uptime()),
      checkedAt: new Date().toISOString(),
    };

    logger.debug(
      { module: 'SystemService', costMs: Date.now() - started, status },
      '健康检查完成',
    );
    return dto;
  }

  // ── private 方法 ─────────────────────────────────────────────────────────

  /** §8 #20 给 Promise 加超时，超时 resolve 为哨兵 'timeout'（reject 透传给 allSettled） */
  private withTimeout<T>(p: Promise<T>, ms: number): Promise<T | 'timeout'> {
    let timer: NodeJS.Timeout;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), ms);
    });
    return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
  }

  /** §8 #21 把 PromiseSettledResult 映射为组件健康：fulfilled→ok/timeout→degraded；rejected→down */
  private mapProbe(r: PromiseSettledResult<boolean | 'timeout'>): ComponentHealth {
    if (r.status === 'fulfilled') {
      return r.value === 'timeout' ? 'degraded' : 'ok';
    }
    return 'down';
  }

  /** §8 #22 取任务统计，provider 缺失或抛错时降级为 {running:0,queued:0} */
  private safeTaskStats(): TaskStatsSnapshot {
    const provider = getTaskStatsProvider();
    if (provider === null) {
      return { running: 0, queued: 0 };
    }
    try {
      return provider.getStats();
    } catch (err) {
      logger.warn({ err }, '获取任务统计失败，降级为 0');
      return { running: 0, queued: 0 };
    }
  }
}
