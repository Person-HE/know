// src/server/graph/graphModule.ts
import type { Express } from 'express';
import {
  registerMigration,
  registerModelInitializer,
  eventBus,
  childLogger,
} from '../common/index';
import { up as m005Up, down as m005Down } from './db/migrations/005_graph';
import { GraphEdge } from './models/GraphEdge';
import { GraphEdgeRepository } from './repositories/GraphEdgeRepository';
import { GraphService, type ITaskService } from './services/GraphService';
import {
  RelationExtractService,
  type IRetrievalService,
  type ILLMProviderFactory,
  type ITokenEstimator,
} from './services/RelationExtractService';
import { GraphController } from './controllers/GraphController';
import { buildGraphRouter } from './routes/graphRoutes';
import { GraphTaskRunner } from './runners/GraphTaskRunner';
import type { DocumentService } from '../kb-doc/services/DocumentService';
import type { KnowledgeBaseService } from '../kb-doc/services/KnowledgeBaseService';
import type { ITaskRunner } from '../task/runners/ITaskRunner';

const log = childLogger('graph:module');

export interface GraphModuleDeps {
  docService: DocumentService;
  kbService: KnowledgeBaseService;
  taskService: ITaskService;
  retrievalService: IRetrievalService;
  llmProviderFactory: ILLMProviderFactory;
  tokenEstimator: ITokenEstimator;
  /** 向 task 模块注册 GraphTaskRunner */
  registerRunner: (runner: ITaskRunner) => void;
}

/**
 * graph 模块装配（bootstrap 阶段调用）：
 * 1) 注册迁移 005 与模型初始化器；
 * 2) 用真实依赖创建服务（去除 stub）；
 * 3) 装配 GraphTaskRunner 并注册到 task 模块；
 * 4) 挂载路由；
 * 5) 订阅 document.deleted 事件（级联清理边）。
 */
export function installGraphModule(app: Express, deps: GraphModuleDeps): void {
  registerMigration({ name: '005_graph', up: m005Up, down: m005Down });
  registerModelInitializer((sequelize) => {
    GraphEdge.initModel(sequelize);
  });
  registerModelInitializer(() => {
    GraphEdge.associate();
  });

  const edgeRepo = new GraphEdgeRepository();

  const extractService = new RelationExtractService(
    edgeRepo,
    deps.docService,
    deps.retrievalService,
    deps.llmProviderFactory,
    deps.tokenEstimator,
  );

  const graphService = new GraphService(
    edgeRepo,
    extractService,
    deps.docService,
    deps.kbService,
    deps.taskService,
    deps.tokenEstimator,
  );

  // 装配并注册图谱任务执行器
  const graphRunner = new GraphTaskRunner(
    extractService,
    edgeRepo,
    deps.docService,
    deps.retrievalService,
    eventBus,
  );
  deps.registerRunner(graphRunner);

  const graphController = new GraphController(graphService);
  app.use('/api/v1', buildGraphRouter(graphController));

  // 订阅 document.deleted：级联清理边
  eventBus.subscribe('document.deleted', async (payload) => {
    const kbId = Number(payload.kbId);
    if (!Number.isInteger(kbId) || kbId <= 0) return;
    await graphService.deleteEdgesByDoc(kbId, payload.docId);
  });

  log.info('graph 模块已加载');
}
