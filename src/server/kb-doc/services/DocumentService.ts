// src/server/kb-doc/services/DocumentService.ts
import fs from 'node:fs';
import path from 'node:path';
import {
  BusinessError,
  ExternalFailureError,
  ERROR_CODES,
  EventBus,
  eventBus,
  buildPaginated,
  BackupService,
  DiskGuard,
  HashService,
  SafePath,
  type JsonValue,
  type Paginated,
} from '../../common/index';
import { Document } from '../models/Document';
import { DocumentRepository } from '../repositories/DocumentRepository';
import { DocumentMetaRepository } from '../repositories/DocumentMetaRepository';
import { KnowledgeBaseService } from './KnowledgeBaseService';
import {
  toDocumentDto,
  toResolvedDocumentDto,
  toResolvedFromRow,
  type DocumentDto,
  type ResolvedDocumentDto,
  type TreeNodeDto,
  type ReadTextResultDto,
  type WriteContentResultDto,
} from '../dto/DocumentDto';
import {
  isDocMetaKey,
  KB_CHART_DOC_ID,
  SYS_META_TITLE,
  SYS_META_SUMMARY,
  SYS_META_KEYWORDS,
  USER_META_TAG,
  type DocumentListOptions,
  type ScanResult,
} from '../types';
import {
  isKbInternalFile,
  isEditableTextExt,
  kbRootDir,
  MAX_EDITABLE_CONTENT_CHARS,
  MAX_KB_DIR_DEPTH,
} from '../constants/knowledgeBase';
import { sha256File } from '../extractors/BinaryExtractor';
import { buildDefaultRegistry } from '../extractors/ExtractorRegistry';
import { logger } from '../../common/index';

const MAX_META_VALUE_CHARS = 256 * 1024;

/** 写回文件所需的外部依赖（由 kbDocModule 注入；未注入时拒绝编辑，避免半吊子状态） */
export interface ContentFsDeps {
  backupService: BackupService;
  diskGuard: DiskGuard;
  hashService: HashService;
}

/**
 * 编辑器保存后的「重建向量索引」钩子。
 * 由 bootstrap 在 ai-engine 装配完成后注入；未注入时保存仍成功，只是索引不刷新。
 */
export type ReindexHook = (docId: string, kbId: number) => Promise<void>;

/** 扫描/导入后「把 pending 文档提交解析」的钩子。
 *
 * 由 bootstrap 在 ai-engine 装配完成后注入（创建 type='parse' 任务）。
 * 未注入时 scan 仍可登记文档，只是不会触发解析——这正是历史上
 * 「文档永远 pending」的成因，故此处做成必填语义：未注入即 warn。
 */
export type ParseEnqueueHook = (kbId: number, docIds: string[]) => Promise<string | null>;

/** 文档服务（v2.0：目录入库/指纹扫描/元数据；被 task、ai-engine、graph 反向调用） */
export class DocumentService {
  /** 解析器注册表（写回后重新抽取正文用；构造开销可忽略） */
  private readonly extractors = buildDefaultRegistry();

  private contentFsDeps: ContentFsDeps | null = null;
  private reindexHook: ReindexHook | null = null;
  private parseEnqueueHook: ParseEnqueueHook | null = null;

  public constructor(
    private readonly repo: DocumentRepository,
    private readonly metaRepo: DocumentMetaRepository,
    private readonly kbService: KnowledgeBaseService,
    private readonly bus: EventBus = eventBus,
  ) {}

  // ── 依赖注入（跨模块，构造期无法提供） ──────────────────────────────────
  /** 由 kbDocModule 装配时注入写回所需的 fs 依赖 */
  public setContentFsDeps(deps: ContentFsDeps): void {
    this.contentFsDeps = deps;
  }

  /** 由 bootstrap 在 ai-engine 就绪后注入保存即重索引钩子 */
  public setReindexHook(hook: ReindexHook): void {
    this.reindexHook = hook;
  }

  /** 由 bootstrap 注入解析任务提交钩子（scan/自愈后触发） */
  public setParseEnqueueHook(hook: ParseEnqueueHook): void {
    this.parseEnqueueHook = hook;
  }

  /** 把该知识库当前所有 pending 文档提交解析任务，返回任务 id（无待解析或钩子未注入时 null）。
   *
   * scan 与启动自愈共用：前者在新增/变更登记后立即触发，后者兜底修复历史遗留。
   * 任务提交失败不抛出——登记已成功，解析可在下次 scan/启动时重试。
   */
  public async enqueuePendingParse(kbId: number): Promise<string | null> {
    if (!this.parseEnqueueHook) {
      logger.warn({ kbId }, '解析任务钩子未注入，pending 文档将不会自动解析');
      return null;
    }
    const pending = await this.repo.findPendingDocIds(kbId);
    if (pending.length === 0) return null;
    return this.parseEnqueueHook(kbId, pending);
  }

  // ── getByIdOrThrow（暴露） ────────────────────────────────────────────────
  public async getByIdOrThrow(docId: string): Promise<Document> {
    const doc = await this.repo.findById(docId);
    if (!doc) throw new BusinessError(ERROR_CODES.KBB405, { docId });
    return doc;
  }

  // ── listByKb ──────────────────────────────────────────────────────────────
  public async listByKb(kbId: number, opts: DocumentListOptions): Promise<Paginated<ResolvedDocumentDto>> {
    await this.kbService.getByIdOrThrow(kbId);
    const result = await this.repo.listByKb(kbId, opts);
    const items = opts.resolved
      ? result.items.map(toResolvedFromRow)
      : result.items.map((r) => toResolvedDocumentFromRow(r.row));
    return buildPaginated(items, result.total, { page: opts.page, pageSize: opts.pageSize });
  }

  /** 详情（resolved）；供全局快捷检索与预览前端使用 */
  public async getDetail(docId: string, resolved = true): Promise<ResolvedDocumentDto> {
    const doc = await this.getByIdOrThrow(docId);
    if (!resolved) {
      return { ...toDocumentDto(doc), title: null, summary: null, keywords: null, tags: null };
    }
    const metas = await this.repo.findMetasByDocIds([docId]);
    const find = (k: string): string | null => metas.find((m) => m.metaKey === k)?.value ?? null;
    return toResolvedDocumentDto(toDocumentDto(doc), {
      title: find(SYS_META_TITLE),
      summary: find(SYS_META_SUMMARY),
      keywords: find(SYS_META_KEYWORDS),
      tags: find(USER_META_TAG),
    });
  }

  // ── getFileTree ───────────────────────────────────────────────────────────
  public async getFileTree(kbId: number): Promise<TreeNodeDto[]> {
    await this.kbService.getByIdOrThrow(kbId);
    const rows = await this.repo.findAllByKb(kbId);
    const root: TreeNodeDto[] = [];
    const dirIndex = new Map<string, TreeNodeDto>();
    const byRel = new Map<string, TreeNodeDto>();

    for (const row of rows) {
      const node: TreeNodeDto = {
        name: row.name,
        relPath: row.relPath,
        type: row.docType,
        docId: row.id,
        parseStatus: row.status,
        fileSize: row.docType === 'dir' ? 0 : Number(row.sizeBytes),
        children: [],
      };
      byRel.set(row.relPath, node);
      if (row.docType === 'dir') dirIndex.set(row.relPath, node);
    }

    // 为缺失的祖先目录创建合成节点（docId=null，size 累加照常）
    const ensureDirs = (relPath: string): void => {
      const segments = relPath.split('/');
      segments.pop();
      let acc = '';
      for (const seg of segments) {
        acc = acc ? `${acc}/${seg}` : seg;
        if (!dirIndex.has(acc)) {
          const node: TreeNodeDto = {
            name: seg,
            relPath: acc,
            type: 'dir',
            docId: null,
            parseStatus: null,
            fileSize: 0,
            children: [],
          };
          dirIndex.set(acc, node);
          byRel.set(acc, node);
        }
      }
    };

    const attach = (node: TreeNodeDto, parentPath: string): void => {
      const parent = dirIndex.get(parentPath);
      if (parent) {
        parent.children.push(node);
      } else {
        root.push(node);
      }
    };

    for (const node of byRel.values()) {
      ensureDirs(node.relPath);
    }
    for (const node of byRel.values()) {
      const parentPath = node.relPath.includes('/') ? node.relPath.slice(0, node.relPath.lastIndexOf('/')) : '';
      attach(node, parentPath);
    }

    // 子树大小累加 + 名序排
    const finalize = (nodes: TreeNodeDto[]): number => {
      let total = 0;
      for (const n of nodes) {
        if (n.type === 'dir') {
          const sub = finalize(n.children);
          n.fileSize = sub;
          n.children.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
        }
        total += n.fileSize ?? 0;
      }
      return total;
    };
    finalize(root);
    root.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
    return root;
  }

  // ── scan（同步） ──────────────────────────────────────────────────────────
  public async scan(kbId: number, dir: string): Promise<ScanResult> {
    await this.kbService.assertWritable(kbId);
    const kb = await this.kbService.getByIdOrThrow(kbId);
    const root = kbRootDir(kb.name);
    if (!fs.existsSync(root)) {
      throw new BusinessError(ERROR_CODES.KBB007, { root: kb.name });
    }

    const scopePrefix = normalizeScanPrefix(dir);
    const result: ScanResult = {
      scanned: 0, added: 0, changed: 0, unchanged: 0, removed: 0, dirs: 0, files: 0, exceededLimits: false,
    };
    const seen = new Set<string>();

    // 阶段一：磁盘遍历（深度 ≤32；EACCES 跳过并告警）
    const stack: Array<{ rel: string; depth: number }> = [{ rel: scopePrefix, depth: 0 }];
    const existing = new Map<string, Document>();
    for (const row of await this.repo.findAllByKb(kbId)) {
      existing.set(row.relPath, row);
    }

    while (stack.length > 0) {
      const { rel, depth } = stack.pop() ?? { rel: '', depth: 0 };
      const abs = rel ? path.join(root, ...rel.split('/')) : root;
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(abs, { withFileTypes: true });
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === 'EACCES' || code === 'EPERM') {
          logger.warn({ path: rel || '/' }, '扫描跳过无权限目录');
          continue;
        }
        throw new ExternalFailureError(ERROR_CODES.KBF002, { path: rel || '/' });
      }

      if (rel) {
        // 目录节点（磁盘存在 → 确保行）
        const dirRow = existing.get(rel);
        seen.add(rel);
        result.scanned += 1;
        result.dirs += 1;
        if (!dirRow || dirRow.docType !== 'dir') {
          const stat = await fs.promises.stat(abs);
          await this.repo.upsertFromScan({ kbId, relPath: rel, name: segName(rel), ext: '', docType: 'dir', sizeBytes: 0, mtimeMs: stat.mtimeMs, sha256: null });
          result.added += 1;
        } else {
          result.unchanged += 1;
        }
      }

      for (const ent of entries) {
        const childRel = rel ? `${rel}/${ent.name}` : ent.name;
        if (depth + 1 > MAX_KB_DIR_DEPTH) {
          result.exceededLimits = true;
          continue;
        }
        // 内部条目（kb.json / .kb_backup/ / .drafts/ / *.bak）在分支前统一跳过：
        // 必须在 isDirectory 之前判，否则 .kb_backup 等隐藏目录会被压栈递归，
        // 其下所有 .bak 备份都会登记成永久 pending 的"文档"。
        if (isKbInternalFile(ent.name)) continue;
        if (ent.isDirectory()) {
          stack.push({ rel: childRel, depth: depth + 1 });
        } else if (ent.isFile()) {
          seen.add(childRel);
          result.scanned += 1;
          result.files += 1;
          const absChild = path.join(root, ...childRel.split('/'));
          const stat = await fs.promises.stat(absChild);
          const ext = extOf(ent.name);
          const row = existing.get(childRel);
          if (row && row.docType === 'file' && Number(row.mtimeMs) === stat.mtimeMs && Number(row.sizeBytes) === stat.size) {
            result.unchanged += 1;
          } else if (row) {
            const sha = await sha256File(absChild);
            await this.repo.upsertFromScan({ kbId, relPath: childRel, name: ent.name, ext, docType: 'file', sizeBytes: stat.size, mtimeMs: stat.mtimeMs, sha256: sha, status: 'pending' });
            result.changed += 1;
          } else {
            const sha = await sha256File(absChild);
            await this.repo.upsertFromScan({ kbId, relPath: childRel, name: ent.name, ext, docType: 'file', sizeBytes: stat.size, mtimeMs: stat.mtimeMs, sha256: sha, status: 'pending' });
            result.added += 1;
          }
        }
        if (result.scanned > 20000) {
          result.exceededLimits = true;
        }
      }
    }

    // 阶段二：DB 有而磁盘无（仅扫描前缀内）→ 清理（仅文件行；目录行交由 deleteDocument 管理）
    for (const [rel, row] of existing) {
      if (!seen.has(rel) && row.docType === 'file' && inScope(rel, scopePrefix)) {
        await this.repo.deleteByIdCascade(row.id);
        this.emitDocumentDeleted(row);
        result.removed += 1;
      }
    }

    await this.kbService.refreshDocCount(kbId);

    // 登记完成后立即提交解析任务，使 scan 路径与 import 路径行为一致。
    // 历史上 scan 只登记 pending 而从不触发解析，ParseTaskRunner 因此成了
    // 「注册了却没人调用」的死代码，文档永远停在 pending。
    // 任务为异步：scan 快速返回，解析进度由前端经 /tasks 轮询可见。
    try {
      const taskId = await this.enqueuePendingParse(kbId);
      if (taskId) logger.info({ kbId, taskId }, '扫描后已提交解析任务');
    } catch (err) {
      logger.warn({ err, kbId }, '扫描后提交解析任务失败（文档已登记，可在下次扫描时重试）');
    }

    return result;
  }

  // ── deleteDocument ────────────────────────────────────────────────────────
  public async deleteDocument(docId: string): Promise<void> {
    const doc = await this.getByIdOrThrow(docId);
    await this.kbService.assertWritable(doc.kbId);
    if (doc.status === 'parsing') {
      throw new BusinessError(ERROR_CODES.KBB009, { docId });
    }
    const kb = await this.kbService.getByIdOrThrow(doc.kbId);
    const root = kbRootDir(kb.name);

    if (doc.docType === 'file') {
      const abs = path.join(root, ...doc.relPath.split('/'));
      try {
        await fs.promises.unlink(abs);
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code !== 'ENOENT') {
          throw new ExternalFailureError(ERROR_CODES.KBF002, { path: doc.relPath });
        }
      }
      await this.repo.deleteByIdCascade(docId);
      this.emitDocumentDeleted(doc);
    } else {
      // 目录：递归删除 fs + 子树行
      const prefix = `${doc.relPath}/`;
      const abs = path.join(root, ...doc.relPath.split('/'));
      await fs.promises.rm(abs, { recursive: true, force: true }).catch((err) => {
        if ((err as { code?: string }).code !== 'ENOENT') {
          throw new ExternalFailureError(ERROR_CODES.KBF002, { path: doc.relPath });
        }
      });
      const rows = await this.repo.findByDirPrefix(doc.kbId, prefix);
      rows.push(doc);
      // 文件先行（深→浅）
      rows.sort((a, b) => b.relPath.length - a.relPath.length);
      for (const r of rows) {
        await this.repo.deleteByIdCascade(r.id);
        this.emitDocumentDeleted(r);
      }
    }
    await this.kbService.refreshDocCount(doc.kbId);
  }

  // ── createMarkdownDocument（选中目录内新建纯 Markdown 文档） ───────────────
  /**
   * 在给定目录（默认库根）新建一个 `.md` 文档：写入默认内容模板，
   * 落盘后复用 scan 让磁盘新文件/新目录入库，随即返回其详情 DTO。
   * 同名自动去重（未命名.md → 未命名 2.md）。
   */
  public async createMarkdownDocument(
    kbId: number,
    req: { dir?: string; name?: string },
  ): Promise<ResolvedDocumentDto> {
    await this.kbService.assertWritable(kbId);
    const kb = await this.kbService.getByIdOrThrow(kbId);
    const root = kbRootDir(kb.name);
    if (!fs.existsSync(root)) {
      throw new BusinessError(ERROR_CODES.KBB007, { root: kb.name });
    }

    const relDir = normalizeScanPrefix(req.dir ?? '/');
    const dirAbs = relDir ? path.join(root, ...relDir.split('/')) : root;
    const safeDirAbs = await SafePath.assertInside(root, dirAbs);
    if (relDir) {
      try {
        await fs.promises.mkdir(safeDirAbs, { recursive: true });
      } catch {
        throw new ExternalFailureError(ERROR_CODES.KBF002, { path: relDir });
      }
    }

    const rawName = req.name ?? '未命名.md';
    const fileName = /\.md$/i.test(rawName) ? rawName : `${rawName}.md`;
    const base = fileName.replace(/\.md$/i, '');

    // 同名去重：读到目录内现有文件名，追加「 N」序号
    let existing: Set<string>;
    try {
      existing = new Set(await fs.promises.readdir(safeDirAbs));
    } catch {
      throw new ExternalFailureError(ERROR_CODES.KBF002, { path: relDir || '/' });
    }
    let finalName = fileName;
    for (let i = 2; existing.has(finalName); i++) {
      finalName = `${base} ${i}.md`;
    }
    const finalRel = relDir ? `${relDir}/${finalName}` : finalName;

    let abs: string;
    try {
      abs = await SafePath.assertInside(root, path.join(root, ...finalRel.split('/')));
      await fs.promises.writeFile(abs, DEFAULT_MARKDOWN_TEMPLATE(base), 'utf8');
    } catch {
      throw new ExternalFailureError(ERROR_CODES.KBF002, { path: finalRel });
    }

    // 复用 scan：写入的目录（若有）与文件都会被 upsert 入库
    await this.scan(kbId, relDir);

    const doc = await this.repo.findByKbPath(kbId, finalRel);
    if (!doc) throw new BusinessError(ERROR_CODES.KBB405, { relPath: finalRel });
    return this.getDetail(doc.id);
  }

  // ── createMarkdownDocumentWithContent（带正文的新建纯 Markdown 文档） ───────
  /**
   * 与 createMarkdownDocument 同链路，但直接写入给定正文（而非默认模板）。
   * 用于「个人经验蒸馏」等需要把生成内容落盘为知识库文档的场景。
   */
  public async createMarkdownDocumentWithContent(
    kbId: number,
    req: { dir?: string; name?: string; content: string },
  ): Promise<ResolvedDocumentDto> {
    await this.kbService.assertWritable(kbId);
    const kb = await this.kbService.getByIdOrThrow(kbId);
    const root = kbRootDir(kb.name);
    if (!fs.existsSync(root)) {
      throw new BusinessError(ERROR_CODES.KBB007, { root: kb.name });
    }

    const relDir = normalizeScanPrefix(req.dir ?? '/');
    const dirAbs = relDir ? path.join(root, ...relDir.split('/')) : root;
    const safeDirAbs = await SafePath.assertInside(root, dirAbs);
    if (relDir) {
      try {
        await fs.promises.mkdir(safeDirAbs, { recursive: true });
      } catch {
        throw new ExternalFailureError(ERROR_CODES.KBF002, { path: relDir });
      }
    }

    const rawName = req.name ?? '未命名.md';
    const fileName = /\.md$/i.test(rawName) ? rawName : `${rawName}.md`;
    const base = fileName.replace(/\.md$/i, '');

    let existing: Set<string>;
    try {
      existing = new Set(await fs.promises.readdir(safeDirAbs));
    } catch {
      throw new ExternalFailureError(ERROR_CODES.KBF002, { path: relDir || '/' });
    }
    let finalName = fileName;
    for (let i = 2; existing.has(finalName); i++) {
      finalName = `${base} ${i}.md`;
    }
    const finalRel = relDir ? `${relDir}/${finalName}` : finalName;

    let abs: string;
    try {
      abs = await SafePath.assertInside(root, path.join(root, ...finalRel.split('/')));
      await fs.promises.writeFile(abs, req.content, 'utf8');
    } catch {
      throw new ExternalFailureError(ERROR_CODES.KBF002, { path: finalRel });
    }

    await this.scan(kbId, relDir);

    const doc = await this.repo.findByKbPath(kbId, finalRel);
    if (!doc) throw new BusinessError(ERROR_CODES.KBB405, { relPath: finalRel });
    return this.getDetail(doc.id);
  }

  // ── getParsedText（暴露给 ai-engine） ─────────────────────────────────────
  public async getParsedText(docId: string): Promise<string | null> {
    const doc = await this.getByIdOrThrow(docId);
    return doc.parsedText && doc.parsedText.length > 0 ? doc.parsedText : null;
  }

  // ── upsertMeta（暴露：ai-engine 写 system 键，draft-profile 写 user 键） ──
  public async upsertMeta(
    docId: string,
    metaKey: string,
    value: JsonValue | null,
    opts?: { scope?: 'system' | 'user'; sortNo?: number; filePath?: string | null },
  ): Promise<void> {
    if (!isDocMetaKey(metaKey) && metaKey !== KB_CHART_DOC_ID) {
      throw new BusinessError(ERROR_CODES.KBP001, { reason: 'meta key 白名单外', metaKey });
    }
    const scope = opts?.scope ?? 'system';
    const isUserKey = metaKey === USER_META_TAG;
    if (isUserKey && scope !== 'user') {
      throw new BusinessError(ERROR_CODES.KBP001, { reason: 'tag 必须 user scope' });
    }
    const doc = await this.getByIdOrThrow(docId);

    // chart 特别键：value 恒 null，走 file_path
    if (metaKey === KB_CHART_DOC_ID || opts?.filePath) {
      await this.metaRepo.upsert({
        docId,
        kbId: doc.kbId,
        metaKey,
        scope,
        value: null,
        filePath: opts?.filePath ?? 'chart.html',
        sortNo: opts?.sortNo ?? 0,
      });
      return;
    }
    const kb = await this.kbService.getByIdOrThrow(doc.kbId);
    const json = JSON.stringify(value);
    if (json.length > MAX_META_VALUE_CHARS) {
      throw new BusinessError(ERROR_CODES.KBP001, { reason: 'meta value 过大（>256KB）' });
    }
    void kb;
    await this.metaRepo.upsert({
      docId,
      kbId: doc.kbId,
      metaKey,
      scope,
      value: json,
      filePath: null,
      sortNo: opts?.sortNo ?? 0,
    });
  }

  // ── recoverStaleParsing（启动自愈：清掉残留的瞬态解析状态） ─────────
  /**
   * 把上次进程遗留的所有 status='parsing' 文档回滚为 'pending'。
   * 必须在任何解析任务排队/运行前调用，保证干净起点；
   * 与 ParseTaskRunner 的中断收尾配合，让 'parsing' 永不可能永久定格。
   */
  public async recoverStaleParsing(): Promise<number> {
    const repaired = await this.repo.resetStaleParsing();
    if (repaired > 0) {
      logger.warn({ repaired }, '启动自愈：回滚残留的 parsing 状态 → pending');
    }
    return repaired;
  }

  // ── parseDocument（暴露：单文档解析，供 ai-engine 重试/管线、导入执行器） ──
  public async parseDocument(
    docId: string,
    extractor: (absPath: string) => Promise<{ text: string | null; pageCount?: number | null; durationMs?: number | null; width?: number | null; height?: number | null; metadata?: unknown; truncated?: boolean }>,
  ): Promise<{ charCount: number }> {
    const doc = await this.getByIdOrThrow(docId);
    if (doc.status === 'parsing') {
      throw new BusinessError(ERROR_CODES.KBB009, { docId });
    }
    const kb = await this.kbService.getByIdOrThrow(doc.kbId);
    const abs = path.join(kbRootDir(kb.name), ...doc.relPath.split('/'));
    await doc.update({ status: 'parsing' });
    try {
      const out = await extractor(abs);
      await doc.update({
        parsedText: out.text ?? null,
        pageCount: out.pageCount ?? null,
        durationMs: out.durationMs ?? null,
        width: out.width ?? null,
        height: out.height ?? null,
        status: 'indexed',
        parseErrorCode: null,
        indexedAt: new Date(),
      });
      const charCount = out.text?.length ?? 0;
      this.bus.publish('document.parsed', { docId, kbId: String(doc.kbId), charCount, occurredAt: new Date().toISOString() });
      return { charCount };
    } catch (err) {
      await doc.update({
        status: 'failed',
        parseErrorCode: err instanceof Error && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
          ? String((err as { code: string }).code)
          : 'KBF001',
      });
      throw err instanceof Error ? err : new ExternalFailureError(ERROR_CODES.KBF001, { docId });
    }
  }

  // ── readDocumentText（编辑器读取原文） ────────────────────────────────────
  /**
   * 读取可编辑文本类文档的**原始内容**（不做任何提取变换）。
   *
   * 不能用 parsedText 代替：MarkdownExtractor 会剥离 front matter 分隔线、
   * 折叠空行并 trim，拿它当编辑源会静默丢失原始格式。
   * 返回的 sha256 供客户端做乐观锁（下次保存时回传 expectedSha256）。
   */
  public async readDocumentText(docId: string): Promise<ReadTextResultDto> {
    const deps = this.contentFsDeps;
    if (!deps) {
      throw new ExternalFailureError(ERROR_CODES.SYSF002, { reason: '内容读取依赖未装配' });
    }

    const doc = await this.getByIdOrThrow(docId);
    if (doc.docType !== 'file' || !isEditableTextExt(doc.ext)) {
      throw new BusinessError(ERROR_CODES.KBB011, { docId, ext: doc.ext, docType: doc.docType });
    }

    const kb = await this.kbService.getByIdOrThrow(doc.kbId);
    const root = kbRootDir(kb.name);
    const abs = await SafePath.assertInside(root, path.join(root, ...doc.relPath.split('/')));

    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(abs);
    } catch {
      throw new BusinessError(ERROR_CODES.SYSB405, { path: doc.relPath });
    }
    if (stat.size > MAX_EDITABLE_CONTENT_CHARS) {
      throw new BusinessError(ERROR_CODES.SYSB003, { reason: '文件超出可编辑上限' });
    }

    const content = await fs.promises.readFile(abs, 'utf8');
    const sha256 = await deps.hashService.hashFile(abs);

    return {
      docId,
      ext: doc.ext,
      fileName: doc.name,
      content,
      sha256,
      sizeBytes: stat.size,
      mtimeMs: Math.trunc(stat.mtimeMs),
    };
  }

  // ── writeDocumentContent（编辑器写回） ────────────────────────────────────
  /**
   * 全量覆盖写入文本类文档，并同步刷新正文与向量索引。
   *
   * 顺序：可写校验 → 类型白名单 → 路径越界校验 → 乐观锁 → 备份 → 原子写 →
   *       更新文件指纹 → 重新解析 → 重建索引。
   * 备份之后的任何失败都会尝试从备份还原（补偿动作），避免「文件改了但 DB 没跟上」。
   */
  public async writeDocumentContent(
    docId: string,
    req: { content: string; expectedSha256?: string | null },
  ): Promise<WriteContentResultDto> {
    const deps = this.contentFsDeps;
    if (!deps) {
      throw new ExternalFailureError(ERROR_CODES.SYSF002, { reason: '写回依赖未装配' });
    }

    const content = req.content;
    const byteLen = Buffer.byteLength(content, 'utf8');
    if (byteLen > MAX_EDITABLE_CONTENT_CHARS) {
      throw new BusinessError(ERROR_CODES.SYSB003, { reason: '内容超出可编辑上限' });
    }

    const doc = await this.getByIdOrThrow(docId);
    await this.kbService.assertWritable(doc.kbId);

    // 目录 / 非文本类型一律拒绝：写回会破坏文件结构
    if (doc.docType !== 'file' || !isEditableTextExt(doc.ext)) {
      throw new BusinessError(ERROR_CODES.KBB011, { docId, ext: doc.ext, docType: doc.docType });
    }
    if (doc.status === 'parsing') {
      throw new BusinessError(ERROR_CODES.KBB009, { docId });
    }

    const kb = await this.kbService.getByIdOrThrow(doc.kbId);
    const root = kbRootDir(kb.name);
    // 越界防御：relPath 来自 DB，仍需断言解析后路径确实落在库根内
    const abs = await SafePath.assertInside(root, path.join(root, ...doc.relPath.split('/')));

    const existed = fs.existsSync(abs);

    // 乐观锁：编辑期间文件被外部程序改动过则拒绝，避免静默覆盖
    if (req.expectedSha256 && existed) {
      const currentHash = await deps.hashService.hashFile(abs);
      if (currentHash !== req.expectedSha256) {
        throw new BusinessError(ERROR_CODES.KBB010, { docId });
      }
    }

    let backupPath: string | null = null;
    try {
      if (existed) {
        backupPath = (await deps.backupService.backupBeforeOverwrite(abs)).backupPath;
      }
      await deps.diskGuard.assertWritable(abs, byteLen);

      // 原子写：tmp → fsync → rename（Windows 同卷 rename 为原子替换）
      const tmpPath = `${abs}.editing.tmp`;
      try {
        await fs.promises.writeFile(tmpPath, content, 'utf8');
        // 同 BackupService：Windows 下 fsync 需写权限句柄，'r' 会抛 EPERM
        const fd = await fs.promises.open(tmpPath, 'r+');
        try {
          await fd.sync();
        } finally {
          await fd.close();
        }
        await fs.promises.rename(tmpPath, abs);
      } catch (err) {
        await fs.promises.rm(tmpPath, { force: true }).catch(() => {});
        throw err instanceof Error ? err : new ExternalFailureError(ERROR_CODES.KBF002, { path: doc.relPath });
      }
    } catch (err) {
      // 补偿：备份已建但写入失败 → 还原原文件
      if (backupPath) {
        try {
          await deps.backupService.restoreFromBackup(abs, backupPath);
        } catch (restoreErr) {
          logger.error({ err: restoreErr, docId, backupPath }, '写回失败后从备份还原失败');
        }
      }
      if (err instanceof BusinessError || err instanceof ExternalFailureError) throw err;
      throw new ExternalFailureError(ERROR_CODES.KBF002, { path: doc.relPath });
    }

    const stat = await fs.promises.stat(abs);
    const sha256 = await deps.hashService.hashFile(abs);

    await doc.update({
      sizeBytes: stat.size,
      mtimeMs: Math.trunc(stat.mtimeMs),
      sha256,
      status: 'pending',
      parseErrorCode: null,
    });

    // 重新抽取正文：Markdown 提取器会剥离 front matter / 折叠空行，
    // 因此不能直接把编辑框内容当作 parsedText，必须走同一套提取器。
    let charCount: number | null = null;
    try {
      const extractor = this.extractors.get(doc.ext);
      const out = await this.parseDocument(docId, (p) => extractor.extract(p));
      charCount = out.charCount;
    } catch (err) {
      logger.warn({ err, docId }, '写回后重新解析失败（内容已保存）');
    }

    // 重建向量索引：失败不影响「已保存」这一事实，但要如实告知调用方
    let reindexed = false;
    let reindexError: string | null = null;
    if (this.reindexHook && charCount !== null) {
      try {
        await this.reindexHook(docId, doc.kbId);
        reindexed = true;
      } catch (err) {
        reindexError = err instanceof Error ? err.message : String(err);
        logger.warn({ err, docId }, '写回后重建向量索引失败（内容已保存，索引待重建）');
      }
    }

    this.bus.publish('document.parsed', {
      docId,
      kbId: String(doc.kbId),
      charCount: charCount ?? 0,
      occurredAt: new Date().toISOString(),
    });

    return {
      docId,
      sizeBytes: stat.size,
      mtimeMs: Math.trunc(stat.mtimeMs),
      sha256,
      charCount,
      backupPath,
      reindexed,
      reindexError,
    };
  }

  // ── 内部工具 ──────────────────────────────────────────────────────────────
  private emitDocumentDeleted(doc: Document): void {
    this.bus.publish('document.deleted', {
      docId: doc.id,
      kbId: String(doc.kbId),
      relPath: doc.relPath,
      occurredAt: new Date().toISOString(),
    });
  }
}

// ── 模块级工具 ───────────────────────────────────────────────────────────────
function toResolvedDocumentFromRow(row: Document): ResolvedDocumentDto {
  return {
    ...toDocumentDto(row),
    title: null,
    summary: null,
    keywords: null,
    tags: null,
  };
}

function normalizeScanPrefix(dir: string | undefined): string {
  if (!dir || dir === '/' || dir === '') return '';
  return dir.replace(/^\/+/, '').replace(/\/+$/, '');
}

function inScope(rel: string, scopePrefix: string): boolean {
  return scopePrefix === '' || rel.startsWith(scopePrefix);
}

function extOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(dot + 1).toLowerCase() : '';
}

function segName(rel: string): string {
  return rel.includes('/') ? rel.slice(rel.lastIndexOf('/') + 1) : rel;
}

/** 新建 Markdown 文档的默认内容模板（后继由编辑器按需扩展） */
function DEFAULT_MARKDOWN_TEMPLATE(title: string): string {
  return `# ${title}

> 开始记录你的知识。这是一份 Markdown 文档，支持标题、列表、任务、表格、引用与代码块。

## 二级标题

- 无序列表项
- 另一项

### 三级标题

1. 有序列表项一
2. 有序列表项二

## 任务

- [ ] 待办事项
- [x] 已完成事项

## 表格

| 列 A | 列 B | 列 C |
| ---- | ---- | ---- |
| 值 1 | 值 2 | 值 3 |

## 代码

\`\`\`ts
console.log('Hello, Knowledge Base');
\`\`\`

## 引用

> 引用一段话，强调关键信息。
`;
}