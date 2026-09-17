// src/server/kb-doc/services/ImportService.ts
import fs from 'node:fs';
import path from 'node:path';
import {
  BusinessError,
  ERROR_CODES,
  EventBus,
  ExternalFailureError,
  eventBus,
  getImportTaskGateway,
} from '../../common/index';
import { isKbInternalFile, kbRootDir, MAX_KB_DIR_DEPTH } from '../constants/knowledgeBase';
import { buildDefaultRegistry, type ExtractorRegistry } from '../extractors/ExtractorRegistry';
import { DocumentRepository } from '../repositories/DocumentRepository';
import type { ImportPreScan } from '../types';
import { DocumentService } from './DocumentService';
import { KnowledgeBaseService } from './KnowledgeBaseService';
import { logger } from '../../common/index';

/** 单次导入任务文件数上限（超出不拒绝，仅 limitHit 标记，可分批导入） */
const MAX_IMPORT_FILES = 20000;

/**
 * 导入服务（v1：异步任务内逐文件 upsert + 解析；预扫描先拒 >2GB 文件）。
 * 任务编排经 IImportTaskGateway（task 模块实现），未注册时 SYSF002。
 * 每文件失败仅记录（status=failed），不中断整体导入。
 */
export class ImportService {
  public constructor(
    private readonly docService: DocumentService,
    private readonly docRepo: DocumentRepository,
    private readonly kbService: KnowledgeBaseService,
    private readonly extractors: ExtractorRegistry = buildDefaultRegistry(),
    private readonly bus: EventBus = eventBus,
  ) {}

  /** 预扫描：只统计不下发任务（供导入前快速反馈，幂等） */
  public async preScan(kbId: number, target: string): Promise<ImportPreScan> {
    await this.kbService.assertWritable(kbId);
    const kb = await this.kbService.getByIdOrThrow(kbId);
    const root = kbRootDir(kb.name);
    if (!fs.existsSync(root)) {
      throw new BusinessError(ERROR_CODES.KBB007, { root: kb.name });
    }
    const scopePrefix = normalizeImportTarget(target);
    const existing = new Set(await this.docRepo.allRelPathsByKb(kbId));

    const pre: ImportPreScan = { totalFiles: 0, skippedNoPermission: 0, oversizeFiles: 0, duplicated: 0, limitHit: false };
    const stack: Array<{ rel: string; depth: number }> = [{ rel: scopePrefix, depth: 0 }];
    while (stack.length > 0) {
      const { rel, depth } = stack.pop() ?? { rel: '', depth: 0 };
      const abs = rel ? path.join(root, ...rel.split('/')) : root;
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(abs, { withFileTypes: true });
      } catch (err) {
        if ((err as { code?: string }).code === 'EACCES' || (err as { code?: string }).code === 'EPERM') {
          logger.warn({ path: rel || '/' }, '导入预扫描跳过无权限目录');
          continue;
        }
        throw new ExternalFailureError(ERROR_CODES.KBF002, { path: rel || '/' });
      }
      for (const ent of entries) {
        const childRel = rel ? `${rel}/${ent.name}` : ent.name;
        if (depth + 1 > MAX_KB_DIR_DEPTH) {
          pre.limitHit = true;
          continue;
        }
        if (ent.isDirectory()) {
          stack.push({ rel: childRel, depth: depth + 1 });
        } else if (ent.isFile()) {
          if (isKbInternalFile(ent.name)) continue;
          pre.totalFiles += 1;
          const stat = await fs.promises.stat(path.join(root, ...childRel.split('/')));
          if (stat.size > MAX_FILE_SIZE_BYTES_CAP) {
            pre.oversizeFiles += 1;
          } else if (existing.has(childRel)) {
            pre.duplicated += 1;
          }
          pre.limitHit = pre.limitHit || pre.totalFiles > MAX_IMPORT_FILES;
        }
      }
    }
    return pre;
  }

  /** 发起异步导入；返回任务 ID（task 模块详情轮询进度） */
  public async startImport(
    kbId: number,
    target: string,
    recursive: boolean,
  ): Promise<{ taskId: string; preScan: ImportPreScan }> {
    await this.kbService.assertWritable(kbId);
    const kb = await this.kbService.getByIdOrThrow(kbId);
    const root = kbRootDir(kb.name);
    if (!fs.existsSync(root)) {
      throw new BusinessError(ERROR_CODES.KBB007, { root: kb.name });
    }
    const preScan = await this.preScan(kbId, target);
    if (preScan.oversizeFiles > 0) {
      throw new BusinessError(ERROR_CODES.KBB001, {
        reason: '目录内含 ≥2GB 文件，导入拒绝（请先移出目标目录）',
        oversizeFiles: preScan.oversizeFiles,
      });
    }
    const gateway = getImportTaskGateway();
    if (gateway === null) {
      throw new ExternalFailureError(ERROR_CODES.SYSF002, { reason: 'IImportTaskGateway 未注册' });
    }

    const { taskId } = await gateway.createImportTask({
      kbId,
      executor: async (execTaskId: string): Promise<void> => {
        const startedAt = Date.now();
        let added = 0;
        let skipped = 0;
        let failed = 0;
        let processed = 0;
        const existing = new Set(await this.docRepo.allRelPathsByKb(kbId));

        const stacks: Array<{ rel: string; depth: number }> = [{ rel: normalizeImportTarget(target), depth: 0 }];
        while (stacks.length > 0) {
          const { rel, depth } = stacks.pop() ?? { rel: '', depth: 0 };
          const abs = rel ? path.join(root, ...rel.split('/')) : root;
          let entries: fs.Dirent[];
          try {
            entries = await fs.promises.readdir(abs, { withFileTypes: true });
          } catch (err) {
            const code = (err as { code?: string }).code;
            if (code === 'EACCES' || code === 'EPERM') {
              logger.warn({ path: rel || '/' }, '导入跳过无权限目录');
              continue;
            }
            throw new ExternalFailureError(ERROR_CODES.KBF002, { path: rel || '/' });
          }
          for (const ent of entries) {
            const childRel = rel ? `${rel}/${ent.name}` : ent.name;
            if (depth + 1 > MAX_KB_DIR_DEPTH) continue;
            if (ent.isDirectory()) {
              stacks.push({ rel: childRel, depth: depth + 1 });
              continue;
            }
            if (!ent.isFile()) continue;
            if (isKbInternalFile(ent.name)) continue;
            processed += 1;
            if (existing.has(childRel)) {
              skipped += 1;
              continue;
            }
            const absChild = path.join(root, ...childRel.split('/'));
            const stat = await fs.promises.stat(absChild);
            if (stat.size > MAX_FILE_SIZE_BYTES_CAP) {
              failed += 1;
              continue;
            }
            const ext = (() => {
              const dot = ent.name.lastIndexOf('.');
              return dot > 0 ? ent.name.slice(dot + 1).toLowerCase() : '';
            })();
            await this.docRepo.upsertFromScan({
              kbId,
              relPath: childRel,
              name: ent.name,
              ext,
              docType: 'file',
              sizeBytes: stat.size,
              mtimeMs: stat.mtimeMs,
              sha256: null,
              status: 'pending',
            });
            const doc = await this.docRepo.findByKbPath(kbId, childRel);
            if (!doc) {
              failed += 1;
              continue;
            }
            const extractor = this.extractors.get(ext);
            try {
              await this.docService.parseDocument(doc.id, (p) => extractor.extract(p));
              added += 1;
            } catch (err) {
              failed += 1;
              logger.warn({ docId: doc.id, relPath: childRel, err }, '导入文件解析失败，继续后续');
            }
          }
        }

        await this.kbService.refreshDocCount(kbId);
        this.bus.publish('import.completed', {
          taskId: execTaskId,
          kbId: String(kbId),
          added,
          skipped,
          totalFiles: processed,
          durationMs: Date.now() - startedAt,
          occurredAt: new Date().toISOString(),
        });
      },
    });
    return { taskId, preScan };
  }
}

/** 磁盘 2GB 上限（预扫描与执行器共用判定） */
const MAX_FILE_SIZE_BYTES_CAP = 2 * 1024 * 1024 * 1024;

/** 导入目标归一化：'' | '/' → ''；去首尾斜杠 */
function normalizeImportTarget(target: string): string {
  if (!target || target === '/') return '';
  return target.replace(/^\/+/, '').replace(/\/+$/, '');
}