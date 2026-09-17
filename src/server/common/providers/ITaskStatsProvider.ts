// src/server/common/providers/ITaskStatsProvider.ts

/** 任务统计快照 */
export interface TaskStatsSnapshot {
  /** 运行中任务数，0~2 */
  running: number;
  /** 排队中任务数 */
  queued: number;
}

/**
 * 由 task 模块在 bootstrap.ts 中反向注册实现，避免 common → task 的反向依赖。
 * common 只持有本接口，不 import 任何 task 模块符号。
 */
export interface ITaskStatsProvider {
  getStats(): TaskStatsSnapshot;
}
