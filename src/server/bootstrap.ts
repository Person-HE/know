// src/server/bootstrap.ts
/**
 * Composition root. Responsibilities:
 * 1. Bind shared infrastructure into the DI container (single instances)
 * 2. Install domain modules via modules/* façades
 * 3. Wire cross-module hooks and adapters (bootstrap/adapters.ts)
 * 4. Run migrations, start scheduler, listen
 *
 * Business logic stays in domain packages; this file only wires.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { createApp, mountFallbackHandlers, type AppConfig } from './app';
import {
  runMigrations,
  closeSequelize,
  logger,
  registerModelInitializer,
  KB_DATA_DIR,
  getVectorDb,
  AppSetting,
  AppSettingRepository,
  SecretStore,
  DiskGuard,
  HashService,
  BackupService,
  SystemService,
  SystemController,
  buildSystemRouter,
  buildInternalRouter,
} from './core/index';
import { container, Tokens } from './core/container';
import { installKbDocModule } from './modules/kb';
import { installTaskModule } from './modules/tasks';
import { installAiEngineModule } from './modules/ai';
import { installGraphModule } from './modules/graph';
import { installDraftProfileModule } from './modules/drafts';
import { createGraphAdapters, createDraftAdapters } from './bootstrap/adapters';

/**
 * Bind process-lifetime shared services into the container.
 * Domain packages that need FS/crypto deps receive these via installer args
 * so SecretStore / DiskGuard / HashService / BackupService stay single instances.
 */
function bindSharedServices(): {
  settingRepo: AppSettingRepository;
  secretStore: SecretStore;
  diskGuard: DiskGuard;
  hashService: HashService;
  backupService: BackupService;
  systemService: SystemService;
  systemController: SystemController;
} {
  const settingRepo = new AppSettingRepository();
  const secretStore = new SecretStore(settingRepo);
  const diskGuard = new DiskGuard(secretStore);
  const hashService = new HashService();
  const backupService = new BackupService(diskGuard, hashService);
  const systemService = new SystemService(KB_DATA_DIR, diskGuard);
  const systemController = new SystemController(
    systemService,
    secretStore,
    diskGuard,
    KB_DATA_DIR,
  );

  container.bind(Tokens.SettingRepo, settingRepo);
  container.bind(Tokens.SecretStore, secretStore);
  container.bind(Tokens.DiskGuard, diskGuard);
  container.bind(Tokens.HashService, hashService);
  container.bind(Tokens.BackupService, backupService);
  container.bind(Tokens.SystemService, systemService);
  container.bind(Tokens.SystemController, systemController);

  return {
    settingRepo,
    secretStore,
    diskGuard,
    hashService,
    backupService,
    systemService,
    systemController,
  };
}

/** Wire editor-save → rebuild that document's vector index. */
function wireReindexHook(
  docService: ReturnType<typeof installKbDocModule>['docService'],
  aiEngine: ReturnType<typeof installAiEngineModule>,
): void {
  // 必须「先删旧分块 + 旧向量再重建」：IndexTaskRunner 只做增量追加，
  // 直接复用会让编辑后的文档在库里留下新旧两份分块，检索结果出现重复段落。
  docService.setReindexHook(async (docId, kbId) => {
    await aiEngine.services.chunkService.deleteChunksByDoc(docId);
    try {
      getVectorDb()
        .prepare('DELETE FROM vec_chunks WHERE doc_id = ?')
        .run(docId);
    } catch (err) {
      logger.warn({ err, docId }, '清理旧向量失败（表可能尚不存在，忽略后继续重建）');
    }
    const text = await docService.getParsedText(docId);
    if (!text || text.trim().length === 0) return;
    const chunks = await aiEngine.services.chunkService.chunkDocument(
      String(kbId),
      docId,
      text,
    );
    await aiEngine.services.embeddingService.embedChunks(String(kbId), chunks);
  });
}

/**
 * Scan/self-heal → enqueue pending parse tasks.
 * 修复「文档永远 pending」：scan 历史上只登记不解析。
 */
function wireParseEnqueueHook(
  docService: ReturnType<typeof installKbDocModule>['docService'],
  taskService: ReturnType<typeof installTaskModule>['taskService'],
): void {
  docService.setParseEnqueueHook(async (kbId, docIds) => {
    if (docIds.length === 0) return null;
    const t = await taskService.createTask({
      type: 'parse',
      kbId: String(kbId),
      payload: { kind: 'parse', kbId: String(kbId), docIds },
      priority: 5,
    });
    logger.info({ taskId: t.id, kbId, docCount: docIds.length }, '解析任务已创建');
    return t.id;
  });
}

/** 服务器启动入口。 */
export async function bootstrap(): Promise<void> {
  const localToken = crypto.randomBytes(32).toString('hex');
  const port = Number(process.env.KB_PORT ?? 3800);

  logger.info({ port, dataDir: KB_DATA_DIR }, 'KB 服务启动中...');

  // 1. Express app
  const appConfig: AppConfig = { port, localToken };
  const app = createApp(appConfig);

  // 1.5 AppSetting has no independent module — register its model initializer first
  registerModelInitializer((sequelize) => {
    AppSetting.initModel(sequelize);
  });

  // 2. Shared infrastructure (single instances via container)
  const shared = bindSharedServices();

  // /internal/* (auth-exempt) and /api/v1/system/* (auth required)
  app.use('/internal', buildInternalRouter(shared.systemController, localToken));
  app.use('/api/v1/system', buildSystemRouter(shared.systemController));

  // 3. Install domain modules (migrations + model init + routes)
  const { docService, kbService } = installKbDocModule(app, {
    hashService: shared.hashService,
    secretStore: shared.secretStore,
    diskGuard: shared.diskGuard,
    backupService: shared.backupService,
  });
  logger.info('kb-doc 模块已加载');
  container.bind(Tokens.DocService, docService);
  container.bind(Tokens.KbService, kbService);

  const { scheduler: taskScheduler, taskService } = installTaskModule(app);
  logger.info('task 模块已加载');
  container.bind(Tokens.TaskService, taskService);
  container.bind(Tokens.TaskScheduler, taskScheduler);

  // ai-engine：用真实 repo/taskService/docService 注入；getParsedText 延迟绑定
  const aiEngine = installAiEngineModule(app, {
    settingRepo: shared.settingRepo,
    taskService,
    docService,
    kbService,
    getParsedText: docService.getParsedText.bind(docService),
  });
  aiEngine.setParsedTextFetcher(docService.getParsedText.bind(docService));
  logger.info('ai-engine 模块已加载');
  container.bind(Tokens.AiEngine, aiEngine);

  // Cross-module hooks (behavior-preserving extraction from prior bootstrap)
  wireReindexHook(docService, aiEngine);
  wireParseEnqueueHook(docService, taskService);

  // graph：装配真实依赖（去 stub）并注册 GraphTaskRunner
  const graphAdapters = createGraphAdapters({ taskService, docService, aiEngine: aiEngine.services });
  installGraphModule(app, {
    docService,
    kbService,
    taskService: graphAdapters.taskService,
    retrievalService: graphAdapters.retrievalService,
    llmProviderFactory: graphAdapters.llmProviderFactory,
    tokenEstimator: graphAdapters.tokenEstimator,
    registerRunner: (runner) => taskService.registerRunner(runner),
  });
  logger.info('graph 模块已加载');

  // draft-profile：注入真实 deps（对话/向量化经 ai-engine 适配）
  const draftAdapters = createDraftAdapters({ aiEngine: aiEngine.services });
  installDraftProfileModule(
    app,
    {
      docService,
      kbService,
      chatService: draftAdapters.chatService,
      embeddingService: draftAdapters.embeddingService,
    },
    {
      hashService: shared.hashService,
      secretStore: shared.secretStore,
      diskGuard: shared.diskGuard,
      backupService: shared.backupService,
    },
  );
  logger.info('draft-profile 模块已加载');

  // 4. Migrations + model init (must run after all modules registered)
  await runMigrations();
  logger.info('数据库迁移 + 模型初始化完成');

  // 4.1 Startup self-heal: roll back residual 'parsing' → 'pending'
  await docService.recoverStaleParsing();
  logger.info('kb-doc 启动自愈完成');

  // 4.5 Recalculate docCount for all KBs (historical data drift)
  try {
    const allKbs = await kbService.list();
    await Promise.all(allKbs.map((kb) => kbService.refreshDocCount(kb.id)));
    logger.info({ count: allKbs.length }, 'docCount 重算完成');
  } catch (err) {
    logger.warn({ err }, 'docCount 重算失败，将在首次请求时按需刷新');
  }

  // 4.6 Start task scheduler (after model init)
  taskScheduler.start();
  logger.info('任务调度器已启动');

  // 4.7 Enqueue leftover pending docs (after scheduler start, else nobody runs them)
  try {
    const allKbs = await kbService.list();
    for (const kb of allKbs) {
      await docService.enqueuePendingParse(kb.id);
    }
  } catch (err) {
    logger.warn({ err }, '遗留 pending 文档入队失败（可在下次扫描时重试）');
  }

  // 5. Fallback middleware (notFound + errorHandler — after all routes)
  mountFallbackHandlers(app);

  // 6. Listen
  app.listen(port, '127.0.0.1', () => {
    logger.info(
      { port, pid: process.pid, localToken: localToken.slice(0, 8) + '...' },
      'KB 服务已启动',
    );
    logger.info('LocalToken (完整，仅显示一次): ' + localToken);
    // CLI token file (%DATA%/.token, two lines: port / token)
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const fs = require('fs');
      const tokenFile = path.join(KB_DATA_DIR, '.token');
      fs.writeFileSync(tokenFile, `${port}\n${localToken}\n`, { mode: 0o600 });
      logger.info({ tokenFile }, 'CLI 令牌文件已写入');
    } catch (err) {
      logger.warn({ err }, 'CLI 令牌文件写入失败');
    }
  });
}

// Auto-start only when run directly (node bootstrap.js)
if (require.main === module) {
  bootstrap().catch((err) => {
    logger.fatal({ err }, '服务启动失败');
    process.exit(1);
  });
}

// Graceful shutdown
process.on('SIGINT', async () => {
  logger.info('收到 SIGINT，正在关闭...');
  await closeSequelize();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  logger.info('收到 SIGTERM，正在关闭...');
  await closeSequelize();
  process.exit(0);
});
