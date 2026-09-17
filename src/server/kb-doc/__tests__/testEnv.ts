// src/server/kb-doc/__tests__/testEnv.ts
/**
 * kb-doc 集成测试环境：临时数据目录 + 真实 sqlite（001+002 迁移）+ 真实服务装配。
 * 关键：必须在任何 kb-doc/common 运行时模块加载前设置 KB_DATA_DIR，
 * 故本文件对运行时依赖一律动态 import（静态 import type 不受影响）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Sequelize } from 'sequelize';
import type { ImportService } from '../services/ImportService';
import type { KnowledgeBaseService } from '../services/KnowledgeBaseService';
import type { DocumentService } from '../services/DocumentService';
import type { PreviewService } from '../services/PreviewService';

export interface KbTestEnv {
  kbService: KnowledgeBaseService;
  docService: DocumentService;
  importService: ImportService;
  previewService: PreviewService;
  dataDir: string;
  close: () => Promise<void>;
}

let cached: KbTestEnv | null = null;

/** 幂等装配；每个测试文件独立 worker，模块注册表互不影响 */
export async function setupKbEnv(): Promise<KbTestEnv> {
  if (cached !== null) return cached;

  const dataDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kb-tool-test-'));
  process.env.KB_DATA_DIR = dataDir;

  const common = await import('../../common/index');
  const m002 = await import('../db/migrations/002_kb');
  const { KnowledgeBase } = await import('../models/KnowledgeBase');
  const { Document } = await import('../models/Document');
  const { DocumentMeta } = await import('../models/DocumentMeta');
  const { KnowledgeBaseRepository } = await import('../repositories/KnowledgeBaseRepository');
  const { DocumentRepository } = await import('../repositories/DocumentRepository');
  const { DocumentMetaRepository } = await import('../repositories/DocumentMetaRepository');
  const { KnowledgeBaseService } = await import('../services/KnowledgeBaseService');
  const { DocumentService } = await import('../services/DocumentService');
  const { PreviewService } = await import('../services/PreviewService');
  const { ImportService } = await import('../services/ImportService');

  common.registerMigration({ name: '002_kb', up: m002.up, down: m002.down });
  common.registerModelInitializer((sequelize: Sequelize) => {
    KnowledgeBase.initModel(sequelize);
    Document.initModel(sequelize);
    DocumentMeta.initModel(sequelize);
  });
  await common.runMigrations();

  const kbRepo = new KnowledgeBaseRepository();
  const docRepo = new DocumentRepository();
  const metaRepo = new DocumentMetaRepository();
  const kbService = new KnowledgeBaseService(kbRepo, docRepo);
  const docService = new DocumentService(docRepo, metaRepo, kbService);
  const previewService = new PreviewService(docService, kbService, metaRepo);
  const importService = new ImportService(docService, docRepo, kbService);

  cached = {
    kbService,
    docService,
    importService,
    previewService,
    dataDir,
    close: () => common.closeSequelize(),
  };
  return cached;
}

/** 在临时库根内写文件并返回 relPath 列表 */
export async function writeFiles(dataDir: string, files: Array<[relPath: string, content: string]>): Promise<void> {
  for (const [rel, content] of files) {
    const abs = path.join(dataDir, ...rel.split('/'));
    await fs.promises.mkdir(path.dirname(abs), { recursive: true });
    await fs.promises.writeFile(abs, content, 'utf8');
  }
}