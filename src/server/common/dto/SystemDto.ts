// src/server/common/dto/SystemDto.ts

/** 依赖组件的探活结果 */
export type ComponentHealth = 'ok' | 'degraded' | 'down';

/** 整体健康状态。任一组件 down → 'down'；任一 degraded 且无 down → 'degraded' */
export type OverallHealth = 'ok' | 'degraded' | 'down';

/**
 * GET /internal/health 的响应数据。
 * 消费者：Electron 主进程 30s 自探活、CLI 启动前探活（架构 12.4 / 13.3）。
 * 设计铁律：不含任何路径、令牌、密钥（该端点无鉴权）。
 */
export interface HealthDto {
  /** 整体状态 */
  status: OverallHealth;
  /** API 版本号，恒为 "v1"。CLI 据此判定版本兼容 */
  apiVersion: string;
  /** 应用语义化版本，取自 package.json */
  appVersion: string;
  /** knowledge.db 探活结果（SELECT 1） */
  db: ComponentHealth;
  /** vectors.db 探活结果（SELECT vec_version()） */
  vectorDb: ComponentHealth;
  /** 数据目录所在磁盘剩余字节数 */
  diskFreeBytes: number;
  /** 剩余空间是否低于 500MB 阈值（NFR 7.1） */
  diskWarning: boolean;
  /** 当前运行中的耗时任务数，上限 2（NFR 7.1） */
  runningTasks: number;
  /** 排队等待中的任务数 */
  queuedTasks: number;
  /** 本地服务已运行秒数，整数 */
  uptimeSeconds: number;
  /** 本次探活生成时刻，ISO8601 字符串 */
  checkedAt: string;
}

/**
 * GET /api/v1/system/disk 的响应数据，同时是 DiskGuard.checkFreeSpace 的返回类型。
 * 承载 NFR 7.1「磁盘剩余 < 500MB 弹出黄色预警条」。
 */
export interface DiskStatusDto {
  /** 被探测的数据目录绝对路径，已脱敏 Windows 用户名段为 %USER% */
  dataDir: string;
  /** 该目录所在卷的总容量（字节） */
  totalBytes: number;
  /** 剩余可用容量（字节，取当前用户可用配额而非 root 保留量） */
  freeBytes: number;
  /** 已用容量（字节）= totalBytes - freeBytes */
  usedBytes: number;
  /** 已用百分比，保留 2 位小数，0~100 */
  usedPercent: number;
  /** 预警阈值（字节），默认 524288000（500MB） */
  thresholdBytes: number;
  /** 是否触发预警：freeBytes < thresholdBytes */
  warning: boolean;
  /** 面向用户的中文提示；warning 为 false 时为空字符串 */
  warningMessage: string;
  /** 探测时刻，ISO8601 */
  checkedAt: string;
}
