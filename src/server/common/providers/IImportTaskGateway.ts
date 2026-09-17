// src/server/common/providers/IImportTaskGateway.ts

/** 导入任务进度回调（task 模块执行器按步调用） */
export interface ImportUnitProgress {
  processed: number;
  total: number;
  currentItem: string;
}

/**
 * 导入任务门面（依赖倒置）。
 * 由 task 模块在 bootstrap 注册实现；kb-doc 只持有本接口发起异步导入。
 * 未注册时 startImport 抛 ExternalFailureError(SYSF002)。
 */
export interface IImportTaskGateway {
  /**
   * 创建并启动一个导入任务。
   * @param params.kbId 目标知识库
   * @param params.executor 按单元执行的导入执行器（task 模块驱动，含进度/暂停/续传）
   */
  createImportTask(params: {
    kbId: number;
    /**
     * 按单元执行的导入执行器（task 模块驱动，含进度/暂停/续传）。
     * 网关将已分配的任务 ID 传入 executor（executor 可能在 createImportTask 返回前同步执行，
     * 不得依赖闭包捕获返回值）。
     */
    executor: (taskId: string) => Promise<void>;
  }): Promise<{ taskId: string }>;
}