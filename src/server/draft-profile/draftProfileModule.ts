// src/server/draft-profile/draftProfileModule.ts
import type { Express } from 'express';
import {
  registerMigration,
  registerModelInitializer,
  eventBus,
  HashService,
  BackupService,
  DiskGuard,
  SecretStore,
  SafePath,
  cacheService,
  AppSettingRepository,
  logger,
} from '../common/index';
import { up as m006Up, down as m006Down } from './db/migrations/006_draft_profile';
import { up as m007Up, down as m007Down } from './db/migrations/007_personal_cognition';
import { AIDraft } from './models/AIDraft';
import { UserProfile } from './models/UserProfile';
import { CognitionLog } from './models/CognitionLog';
import { ProfileCoverage } from './models/ProfileCoverage';
import { CognitionTopic } from './models/CognitionTopic';
import { AIDraftRepository } from './repositories/AIDraftRepository';
import { UserProfileRepository } from './repositories/UserProfileRepository';
import { CognitionLogRepository } from './repositories/CognitionLogRepository';
import { ProfileCoverageRepository } from './repositories/ProfileCoverageRepository';
import { CognitionTopicRepository } from './repositories/CognitionTopicRepository';
import { DraftService } from './services/DraftService';
import { DraftCommitService } from './services/DraftCommitService';
import { DiffService } from './services/DiffService';
import { UserProfileService } from './services/UserProfileService';
import { CognitionService } from './services/CognitionService';
import { CaptureService } from './services/CaptureService';
import { DraftController } from './controllers/DraftController';
import { ProfileController } from './controllers/ProfileController';
import { CognitionController } from './controllers/CognitionController';
import { CaptureController } from './controllers/CaptureController';
import { buildDraftRouter } from './routes/draftRoutes';
import { buildProfileRouter } from './routes/profileRoutes';
import { buildCognitionRouter } from './routes/cognitionRoutes';

/**
 * draft-profile 模块装配（bootstrap 阶段调用）：
 * 1) 注册迁移 006 与模型初始化器；
 * 2) 创建全部服务与控制器；
 * 3) 挂载 /api/v1 路由；
 * 4) 订阅 document.deleted 事件清理关联草稿。
 */
/** Shared FS/crypto deps. Prefer bootstrap-injected single instances from container. */
export interface DraftProfileSharedDeps {
  hashService?: HashService;
  secretStore?: SecretStore;
  diskGuard?: DiskGuard;
  backupService?: BackupService;
}

export function installDraftProfileModule(
  app: Express,
  deps?: {
    docService?: {
      getByIdOrThrow(docId: string): Promise<{ id: string; kbId: number; relPath: string; parsedText: string | null }>;
    };
    kbService?: {
      assertWritable(kbId: number): Promise<void>;
      getByIdOrThrow(kbId: number): Promise<{ id: number; name: string }>;
    };
    chatService?: {
      rewriteDocument(content: string, instruction: string): Promise<string>;
      chat(prompt: string): Promise<string>;
    };
    embeddingService?: {
      embed(text: string): Promise<string>;
      remove?(vectorId: string): void;
    };
  },
  shared?: DraftProfileSharedDeps,
): void {
  registerMigration({ name: '006_draft_profile', up: m006Up, down: m006Down });
  registerMigration({ name: '007_personal_cognition', up: m007Up, down: m007Down });
  registerModelInitializer((sequelize) => {
    AIDraft.initModel(sequelize);
    UserProfile.initModel(sequelize);
    CognitionLog.initModel(sequelize);
    ProfileCoverage.initModel(sequelize);
    CognitionTopic.initModel(sequelize);
  });

  const draftRepo = new AIDraftRepository();
  const profileRepo = new UserProfileRepository();
  const cognitionRepo = new CognitionLogRepository();
  const coverageRepo = new ProfileCoverageRepository();
  const topicRepo = new CognitionTopicRepository();

  // Prefer bootstrap-injected single instances; fall back to local construction.
  const hashService = shared?.hashService ?? new HashService();
  const secretStore = shared?.secretStore ?? new SecretStore(new AppSettingRepository());
  const diskGuard = shared?.diskGuard ?? new DiskGuard(secretStore);
  const backupService = shared?.backupService ?? new BackupService(diskGuard, hashService);

  // 真实依赖（由 bootstrap 注入）；缺失时抛错以暴露装配问题
  if (!deps?.docService || !deps?.kbService || !deps?.chatService || !deps?.embeddingService) {
    throw new Error('draft-profile 模块缺少注入依赖（docService/kbService/chatService/embeddingService）');
  }
  const docService = deps.docService;
  const kbService = deps.kbService;
  const chatService = deps.chatService;
  const embeddingService = deps.embeddingService;

  const draftService = new DraftService(
    draftRepo, docService, kbService, chatService,
    hashService, SafePath, backupService, diskGuard,
    eventBus, cacheService,
  );

  const draftCommitService = new DraftCommitService(
    draftRepo, docService, kbService,
    hashService, backupService, SafePath, diskGuard,
    eventBus, cacheService,
  );

  const diffService = new DiffService(
    draftRepo, docService, kbService, cacheService,
  );

  const profileService = new UserProfileService(
    profileRepo, chatService, embeddingService, eventBus,
  );

  const cognitionService = new CognitionService(
    cognitionRepo, chatService, embeddingService, profileRepo, eventBus,
  );

  const captureService = new CaptureService(
    cognitionRepo, coverageRepo, topicRepo, profileRepo, chatService, embeddingService, eventBus,
  );

  const draftController = new DraftController(draftService, draftCommitService, diffService, docService);
  const profileController = new ProfileController(profileService, cognitionService);
  const cognitionController = new CognitionController(cognitionService);
  const captureController = new CaptureController(captureService);

  app.use('/api/v1', buildDraftRouter(draftController));
  app.use('/api/v1', buildProfileRouter(profileController, captureController));
  app.use('/api/v1', buildCognitionRouter(cognitionController, captureController));

  // Subscribe document.deleted event to clean up related drafts
  eventBus.subscribe('document.deleted', async (event) => {
    try {
      const docId = (event as { docId?: string }).docId;
      if (!docId) return;
      const relatedDrafts = await draftRepo.findByTargetDoc(docId);
      for (const draft of relatedDrafts) {
        if (draft.status === 'pending') {
          await draftRepo.markRejected(draft.id);
          logger.info({ draftId: draft.id, docId }, '自动拒绝已删除文档关联的草稿');
        }
      }
    } catch (err) {
      logger.warn({ err, event }, '处理 document.deleted 事件失败');
    }
  });
}
