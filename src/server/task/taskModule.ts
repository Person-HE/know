// src/server/task/taskModule.ts
import type { Express } from 'express';
import {
  registerMigration,
  registerModelInitializer,
  registerImportTaskGateway,
  MAX_CONCURRENT_TASKS,
  eventBus,
  TASKS_DIR,
  logger,
} from '../common/index';
import { up as m003Up, down as m003Down } from './db/migrations/003_task';
import { Task } from './models/Task';
import { TaskRepository } from './repositories/TaskRepository';
import { TaskStateMachine } from './services/TaskStateMachine';
import { ProgressReporter } from './services/ProgressReporter';
import { CheckpointService } from './services/CheckpointService';
import { TaskScheduler } from './services/TaskScheduler';
import { TaskService } from './services/TaskService';
import { TaskController } from './controllers/TaskController';
import { buildTaskRouter } from './routes/taskRoutes';
import { TaskRunnerRegistry } from './runners/TaskRunnerRegistry';
import { ImportTaskRunner } from './runners/ImportTaskRunner';

export interface TaskModuleResult {
  scheduler: TaskScheduler;
  taskService: TaskService;
}

/**
 * task 模块装配（bootstrap 阶段调用）：
 * 1) 注册迁移 003 与模型初始化器；
 * 2) 创建仓储、服务、调度器、控制器；
 * 3) 注册 IImportTaskGateway（供 kb-doc 异步导入）；
 * 4) 挂载 /api/v1/tasks* 路由；
 * 返回 scheduler 与 taskService（供 bootstrap 在有 AI 服务后注册各类 Runner）。
 */
export function installTaskModule(app: Express): TaskModuleResult {
  registerMigration({ name: '003_task', up: m003Up, down: m003Down });
  registerModelInitializer((sequelize) => {
    Task.initModel(sequelize);
  });

  const taskRepo = new TaskRepository();
  const _stateMachine = new TaskStateMachine();
  const progressReporter = new ProgressReporter(taskRepo, eventBus);
  const checkpointService = new CheckpointService(TASKS_DIR);
  const runnerRegistry = new TaskRunnerRegistry();

  // TaskService ↔ TaskScheduler is a two-way dependency: scheduler drives
  // executeTask, service enqueues new tasks. Create service first (scheduler
  // not yet available), then inject via setScheduler — no type assertion.
  const taskService = new TaskService(
    taskRepo,
    checkpointService,
    progressReporter,
    eventBus,
    runnerRegistry,
  );

  const scheduler = new TaskScheduler(taskRepo, taskService, MAX_CONCURRENT_TASKS);
  taskService.setScheduler(scheduler);

  // IImportTaskGateway：kb-doc 异步导入经由此创建 import 任务并绑定执行器
  const importRunner = new ImportTaskRunner();
  taskService.registerRunner(importRunner);
  registerImportTaskGateway({
    createImportTask: async ({ kbId, executor }) => {
      const task = await taskService.createTask({
        type: 'import',
        kbId: String(kbId),
        payload: { kind: 'import', kbId: String(kbId), sourcePath: '' },
        priority: 5,
      });
      importRunner.bindExecutor(task.id, executor);
      logger.info({ taskId: task.id, kbId }, '导入任务已创建');
      return { taskId: task.id };
    },
  });

  const taskController = new TaskController(taskService);
  app.use('/api/v1', buildTaskRouter(taskController));

  return { scheduler, taskService };
}
