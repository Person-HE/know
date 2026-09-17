// src/server/kb-doc/kbDocModule.ts
import type { Express } from 'express';
import {
  registerKbReadonlyResolver,
  registerMigration,
  registerModelInitializer,
  BackupService,
  DiskGuard,
  HashService,
  SecretStore,
  type IKbReadonlyResolver,
} from '../common/index';
import { AppSettingRepository } from '../common/repositories/AppSettingRepository';
import { up as m002Up, down as m002Down } from './db/migrations/002_kb';
import { KnowledgeBase } from './models/KnowledgeBase';
import { Document } from './models/Document';
import { DocumentMeta } from './models/DocumentMeta';
import { KnowledgeBaseRepository } from './repositories/KnowledgeBaseRepository';
import { DocumentRepository } from './repositories/DocumentRepository';
import { DocumentMetaRepository } from './repositories/DocumentMetaRepository';
import { KnowledgeBaseService } from './services/KnowledgeBaseService';
import { DocumentService } from './services/DocumentService';
import { PreviewService } from './services/PreviewService';
import { ImportService } from './services/ImportService';
import { KnowledgeBaseController } from './controllers/KnowledgeBaseController';
import { DocumentController } from './controllers/DocumentController';
import { ImportController } from './controllers/ImportController';
import { buildKbRouter } from './routes/kbRoutes';

/** Shared FS/crypto deps. Prefer bootstrap-injected single instances from container. */
export interface KbDocSharedDeps {
  hashService?: HashService;
  secretStore?: SecretStore;
  diskGuard?: DiskGuard;
  backupService?: BackupService;
}

export interface KbDocModuleResult {
  docService: import('./services/DocumentService').DocumentService;
  kbService: import('./services/KnowledgeBaseService').KnowledgeBaseService;
}

/**
 * kb-doc 模块装配（bootstrap 阶段调用）：
 * 1) 注册迁移 002 与模型初始化器；
 * 2) 反向注入 IKbReadonlyResolver（common 依赖倒置）；
 * 3) 挂载 /api/v1/knowledge-bases* 路由。
 * 返回装配好的服务对象（供 IImportTaskGateway 实现方在后续模块中消费）。
 */
export function installKbDocModule(app: Express, shared?: KbDocSharedDeps): KbDocModuleResult {
  registerMigration({ name: '002_kb', up: m002Up, down: m002Down });
  registerModelInitializer((sequelize) => {
    KnowledgeBase.initModel(sequelize);
    Document.initModel(sequelize);
    DocumentMeta.initModel(sequelize);
  });

  const kbRepo = new KnowledgeBaseRepository();
  const docRepo = new DocumentRepository();
  const metaRepo = new DocumentMetaRepository();
  const kbService = new KnowledgeBaseService(kbRepo, docRepo);
  const docService = new DocumentService(docRepo, metaRepo, kbService);

  // 编辑器写回依赖（备份 / 磁盘余量 / 哈希）。优先使用 bootstrap 注入的单例。
  const hashService = shared?.hashService ?? new HashService();
  const secretStore = shared?.secretStore ?? new SecretStore(new AppSettingRepository());
  const diskGuard = shared?.diskGuard ?? new DiskGuard(secretStore);
  const backupService = shared?.backupService ?? new BackupService(diskGuard, hashService);
  docService.setContentFsDeps({
    backupService,
    diskGuard,
    hashService,
  });
  const previewService = new PreviewService(docService, kbService, metaRepo);
  const importService = new ImportService(docService, docRepo, kbService);

  const readonlyResolver: IKbReadonlyResolver = {
    getReadonlyState: async (kbId: string) => kbService.getReadonlyState(Number(kbId)),
  };
  registerKbReadonlyResolver(readonlyResolver);

  const kbController = new KnowledgeBaseController(kbService);
  const docController = new DocumentController(docService, previewService);
  const importController = new ImportController(importService);
  app.use('/api/v1', buildKbRouter(kbController, docController, importController));

  return { docService, kbService };
}