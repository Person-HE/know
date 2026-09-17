// src/server/ai-engine/aiEngineModule.ts
import type { Express } from 'express';
import {
  registerMigration,
  registerModelInitializer,
  logger,
} from '../common/index';
import { up as m004Up, down as m004Down } from './db/migrations/004_ai_engine';
import { DocumentChunk } from './models/DocumentChunk';
import { ChatMessage } from './models/ChatMessage';
import { DocumentChunkRepository } from './repositories/DocumentChunkRepository';
import { ChatMessageRepository } from './repositories/ChatMessageRepository';
import { ProviderRegistry } from './providers/ProviderRegistry';
import { OpenAiCompatProvider } from './providers/OpenAiCompatProvider';
import { OllamaEmbeddingProvider } from './providers/OllamaEmbeddingProvider';
import { ChunkService } from './services/ChunkService';
import { EmbeddingService } from './services/EmbeddingService';
import { RetrievalService } from './services/RetrievalService';
import { DistillService } from './services/DistillService';
import { PersonalDistillService } from './services/PersonalDistillService';
import { ChatService } from './services/ChatService';
import { TokenEstimator } from './services/TokenEstimator';
import { AiEngineController } from './controllers/AiEngineController';
import { PersonalDistillController } from './controllers/PersonalDistillController';
import { buildAiEngineRouter } from './routes/aiEngineRoutes';
import { buildPersonalDistillRouter } from './routes/personalDistillRoutes';
import { AppSettingRepository } from '../common/repositories/AppSettingRepository';
import { DocumentRepository } from '../kb-doc/repositories/DocumentRepository';
import { buildDefaultRegistry } from '../kb-doc/extractors/ExtractorRegistry';
import type { DocumentService } from '../kb-doc/services/DocumentService';
import type { KnowledgeBaseService } from '../kb-doc/services/KnowledgeBaseService';
import { ParseTaskRunner } from '../task/runners/ParseTaskRunner';
import { DistillTaskRunner } from '../task/runners/DistillTaskRunner';
import { IndexTaskRunner } from '../task/runners/IndexTaskRunner';
import type { TaskService } from '../task/services/TaskService';

/**
 * ai-engine 模块装配（bootstrap 阶段调用）：
 * 1) 注册迁移 004 与模型初始化器；
 * 2) 创建 provider 注册表并注册默认供应商；
 * 3) 创建 services 依赖图；
 * 4) 挂载 /api/v1 路由。
 */
export interface AiEngineServices {
  providerRegistry: ProviderRegistry;
  chunkRepo: DocumentChunkRepository;
  chatMessageRepo: ChatMessageRepository;
  chunkService: ChunkService;
  embeddingService: EmbeddingService;
  retrievalService: RetrievalService;
  chatService: ChatService;
  distillService: DistillService;
  personalDistillService: PersonalDistillService | null;
  openAiProvider: OpenAiCompatProvider;
}

export interface AiEngineModuleResult {
  setParsedTextFetcher: (fn: (docId: string) => Promise<string | null>) => void;
  services: AiEngineServices;
}

export function installAiEngineModule(
  app: Express,
  opts?: {
    settingRepo?: AppSettingRepository;
    taskService?: TaskService;
    docService?: DocumentService;
    kbService?: KnowledgeBaseService;
    getParsedText?: (docId: string) => Promise<string | null>;
  },
): AiEngineModuleResult {
  // 1. Migration & Model init
  registerMigration({ name: '004_ai_engine', up: m004Up, down: m004Down });
  registerModelInitializer((sequelize) => {
    DocumentChunk.initModel(sequelize);
    ChatMessage.initModel(sequelize);
  });

  // 2. Providers — 使用 bootstrap 传入的已初始化 repo，避免启动时 Sequelize 未就绪
  const providerRegistry = new ProviderRegistry();
  const openAiProvider = new OpenAiCompatProvider(opts?.settingRepo);
  providerRegistry.registerLlm(openAiProvider);
  providerRegistry.registerEmbedding(openAiProvider);

  // 本地 embedding 供应商（Feature 1：改用 Ollama 外部进程提供嵌入模型，避免 transformers.js OOM）
  const localEmbeddingProvider = new OllamaEmbeddingProvider();
  providerRegistry.registerEmbedding(localEmbeddingProvider);

  // embedding 供应商解析：读取 ai.embeddingProvider 设置（'api' 走远端，否则本地模型）
  providerRegistry.setEmbeddingIdResolver(async () => {
    const v = await openAiProvider.readSetting('ai.embeddingProvider');
    return v === 'api' ? 'api' : 'local';
  });

  // 3. Repositories
  const chunkRepo = new DocumentChunkRepository();
  const chatMessageRepo = new ChatMessageRepository();

  // 4. Services — getParsedText 延迟绑定（由 bootstrap 在 kbDocModule 之后注入）
  const getParsedTextFn = opts?.getParsedText ?? (async (_docId: string) => null);
  const chunkService = new ChunkService(chunkRepo);
  const embeddingService = new EmbeddingService(providerRegistry);
  const distillService = new DistillService(providerRegistry, getParsedTextFn);
  const retrievalService = new RetrievalService(providerRegistry);
  const chatService = new ChatService(retrievalService, providerRegistry, chatMessageRepo);

  // 4.5 注册 AI 相关任务 Runner（task 模块已就绪时）
  const taskService = opts?.taskService;
  if (taskService) {
    const docRepo = new DocumentRepository();
    const extractors = buildDefaultRegistry();
    const parseTarget = opts?.docService ?? {
      async parseDocument(
        docId: string,
        _extractor: (absPath: string) => Promise<{
          text: string | null;
          pageCount?: number | null;
          durationMs?: number | null;
          width?: number | null;
          height?: number | null;
          metadata?: unknown;
          truncated?: boolean;
        }>,
      ): Promise<{ charCount: number }> {
        throw new Error(`parseDocument stub (${docId})`);
      },
    };
    const parseRunner = new ParseTaskRunner(parseTarget, docRepo, extractors);
    const distillFileRunner = new DistillTaskRunner('distill_file', distillService);
    const distillFolderRunner = new DistillTaskRunner('distill_folder', distillService);
    const indexRunner = new IndexTaskRunner(
      docRepo,
      chunkService,
      embeddingService,
      getParsedTextFn,
    );
    try {
      taskService.registerRunner(parseRunner);
      taskService.registerRunner(distillFileRunner);
      taskService.registerRunner(distillFolderRunner);
      taskService.registerRunner(indexRunner);
    } catch (err) {
      logger.warn({ err }, 'AI 任务 Runner 注册失败（可能已注册）');
    }
  }

  // 5. Controller & Router
  const controller = new AiEngineController({
    distillService,
    chatService,
    chunkService,
    embeddingService,
    docService: opts?.docService,
    getParsedText: opts?.getParsedText ?? ((docId) => distillService.getParsedText(docId)),
  });
  app.use('/api/v1', buildAiEngineRouter(controller));

  // 5.5 个人经验蒸馏（Feature 2）：扫描 AI 工具记忆/偏好 → LLM 蒸馏 → 沉淀进个人知识库 KB
  let personalDistillService: PersonalDistillService | null = null;
  if (opts?.docService && opts?.kbService) {
    const mdExtractor = buildDefaultRegistry().get('md');
    personalDistillService = new PersonalDistillService(
      providerRegistry,
      opts.docService,
      opts.kbService,
      chunkService,
      embeddingService,
      mdExtractor,
    );
    const personalDistillController = new PersonalDistillController(personalDistillService);
    app.use('/api/v1', buildPersonalDistillRouter(personalDistillController));
  } else {
    logger.warn('docService 或 kbService 未注入，个人经验蒸馏路由未挂载');
  }

  logger.info('ai-engine 模块已加载');

  return {
    setParsedTextFetcher: (fn: (docId: string) => Promise<string | null>) => {
      distillService.getParsedText = fn;
    },
    services: {
      providerRegistry,
      chunkRepo,
      chatMessageRepo,
      chunkService,
      embeddingService,
      retrievalService,
      chatService,
      distillService,
      personalDistillService,
      openAiProvider,
    },
  };
}
