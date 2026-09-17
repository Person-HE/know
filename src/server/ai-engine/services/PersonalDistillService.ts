// src/server/ai-engine/services/PersonalDistillService.ts
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {
  BusinessError,
  ERROR_CODES,
  childLogger,
  AI_TIMEOUT_MS,
} from '../../common/index';
import type { ProviderRegistry } from '../providers/ProviderRegistry';
import type { KnowledgeBaseService } from '../../kb-doc/services/KnowledgeBaseService';
import type { DocumentService } from '../../kb-doc/services/DocumentService';
import type { ChunkService } from './ChunkService';
import type { EmbeddingService } from './EmbeddingService';
import type { IContentExtractor } from '../../kb-doc/extractors/IContentExtractor';
import type { LlmMessage } from '../providers/ILlmProvider';

const log = childLogger('ai-engine:PersonalDistillService');

/** 个人经验蒸馏的固定落点知识库名称（Feature 2：沉淀进「个人知识库」而非 vec_personal） */
export const PERSONAL_KB_NAME = '个人知识库';

const MAX_FILE_BYTES = 256 * 1024;
const MAX_PREVIEW_CHARS = 600;
const MAX_PER_FILE_CHARS = 4000;
const MAX_TOTAL_CHARS = 32000;

/** 仅允许扫描的白名单来源目录（用户决策：.workbuddy / .trae / .openclaw） */
const SOURCE_DIRS = ['.workbuddy', '.trae', '.openclaw'] as const;

/** 递归时跳过的目录（体积大、无记忆价值、或含密钥） */
const EXCLUDED_DIRS = new Set([
  'node_modules', '.git', 'cache', 'dist', 'build', '.cache',
  'sessions', 'history', 'logs', 'tmp', 'temp', '.vite', 'out',
]);

/** 排除的文件名（密钥/凭证/锁文件，绝不读取） */
const SECRET_NAME_RE = /(\.env|secret|credential|token|\.key|\.pem|\.p12|\.pfx|\.lock)$/i;

export interface DistillSourceFile {
  source: string;
  absPath: string;
  relPath: string;
  title: string;
  sizeBytes: number;
  preview: string;
}

export interface DistillScanResult {
  sources: { name: string; home: string; exists: boolean }[];
  files: DistillSourceFile[];
}

export interface DistillImportResult {
  kbId: number;
  docId: string;
  title: string;
  charCount: number;
}

/**
 * 个人经验蒸馏服务（Feature 2）。
 *
 * 流程：扫描用户白名单 AI 工具目录（.workbuddy / .trae / .openclaw）中的记忆/偏好
 * .md 文件（只读、排除密钥）→ 聚合后用 LLM 结构化蒸馏 → 落盘到固定的「个人知识库」
 * KB 作为普通文档，走正常 parse→chunk→embed 链路进入 RAG 检索。
 */
export class PersonalDistillService {
  public constructor(
    private readonly providerRegistry: ProviderRegistry,
    private readonly docService: DocumentService,
    private readonly kbService: KnowledgeBaseService,
    private readonly chunkService: ChunkService,
    private readonly embeddingService: EmbeddingService,
    private readonly markdownExtractor: IContentExtractor,
  ) {}

  // ── scan：扫描白名单来源目录，返回候选 .md 文件 ───────────────────────────
  public async scan(sources?: string[]): Promise<DistillScanResult> {
    const home = os.homedir();
    const wanted = sources && sources.length > 0 ? sources : [...SOURCE_DIRS];
    const sourceStatus = wanted.map((name) => ({
      name,
      home,
      exists: fs.existsSync(path.join(home, name)),
    }));

    const files: DistillSourceFile[] = [];
    for (const name of wanted) {
      const root = path.join(home, name);
      if (!fs.existsSync(root)) continue;
      await this.walk(root, root, name, files);
    }
    files.sort((a, b) => a.source.localeCompare(b.source) || a.relPath.localeCompare(b.relPath));
    return { sources: sourceStatus, files };
  }

  private async walk(root: string, dir: string, source: string, out: DistillSourceFile[]): Promise<void> {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (out.length > 2000) return;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (EXCLUDED_DIRS.has(ent.name)) continue;
        await this.walk(root, abs, source, out);
      } else if (ent.isFile() && /\.md$/i.test(ent.name)) {
        if (SECRET_NAME_RE.test(ent.name)) continue;
        let stat: fs.Stats;
        try {
          stat = await fs.promises.stat(abs);
        } catch {
          continue;
        }
        if (stat.size > MAX_FILE_BYTES) continue;
        const relPath = path.relative(root, abs).split(path.sep).join('/');
        let preview = '';
        try {
          const txt = await fs.promises.readFile(abs, 'utf8');
          preview = txt.slice(0, MAX_PREVIEW_CHARS).replace(/\s+/g, ' ').trim();
        } catch {
          preview = '';
        }
        out.push({
          source,
          absPath: abs,
          relPath,
          title: ent.name,
          sizeBytes: stat.size,
          preview,
        });
      }
    }
  }

  // ── distill：聚合候选文件 → LLM 结构化蒸馏 → 返回 Markdown ─────────────────
  public async distillToMarkdown(opts: { sources?: string[]; files?: string[] }): Promise<string> {
    const files = await this.resolveFiles(opts);
    if (files.length === 0) {
      throw new BusinessError(ERROR_CODES.AIB003, {
        reason: '未找到可蒸馏的源文件，请确认来源目录存在且含 .md 记忆/偏好文件',
      });
    }

    let total = 0;
    const sections: string[] = [];
    for (const f of files) {
      let content = '';
      try {
        content = await fs.promises.readFile(f.absPath, 'utf8');
      } catch {
        continue;
      }
      const truncated = content.length > MAX_PER_FILE_CHARS ? content.slice(0, MAX_PER_FILE_CHARS) : content;
      total += truncated.length;
      if (total > MAX_TOTAL_CHARS) break;
      sections.push(`### 来源：${f.source} / ${f.relPath}\n\n${truncated}`);
    }
    if (sections.length === 0) {
      throw new BusinessError(ERROR_CODES.AIB003, { reason: '源文件读取为空，无法蒸馏' });
    }

    const corpus = sections.join('\n\n---\n\n');
    const provider = this.providerRegistry.resolveLlm();
    const messages = this.buildPrompt(corpus);
    const completion = await provider.complete(messages, { temperature: 0.3, timeoutMs: AI_TIMEOUT_MS });
    const md = completion.content.trim();
    if (!md) {
      throw new BusinessError(ERROR_CODES.AIB003, { reason: 'LLM 蒸馏返回为空' });
    }
    return md;
  }

  private async resolveFiles(opts: { sources?: string[]; files?: string[] }): Promise<DistillSourceFile[]> {
    if (opts.files && opts.files.length > 0) {
      const out: DistillSourceFile[] = [];
      for (const p of opts.files) {
        try {
          const stat = await fs.promises.stat(p);
          if (!stat.isFile() || !/\.md$/i.test(p)) continue;
          if (SECRET_NAME_RE.test(path.basename(p))) continue;
          out.push({
            source: '(指定)', absPath: p, relPath: path.basename(p),
            title: path.basename(p), sizeBytes: stat.size, preview: '',
          });
        } catch {
          /* 跳过不可读文件 */
        }
      }
      return out;
    }
    const scanned = await this.scan(opts.sources);
    return scanned.files;
  }

  private buildPrompt(corpus: string): LlmMessage[] {
    const system = [
      '你是一名严谨的「个人知识库策展员」。下面是一组来自用户各类 AI 智能体工具',
      '（.workbuddy / .trae / .openclaw 等）的记忆文件、偏好文件与经验记录（已脱敏、仅含 .md）。',
      '',
      '请将其蒸馏为一篇结构化的 Markdown 文档，沉淀该用户的：',
      '1. 个人画像与长期偏好（沟通方式、协作边界、工具哲学）',
      '2. 真实做过/经历过的项目、工程与关键决策（严格区分「了解」与「做过」，不得杜撰原文没有的内容）',
      '3. 踩过的坑、失败经历与纠正方法（可复用的教训）',
      '4. 工作流与方法论（SOP、双 Gate 确认、反编造原则等）',
      '5. 当前主线与关注事项',
      '',
      '要求：',
      '- 仅基于提供的文本，严禁编造原文没有的信息、数值或经历；原文未提供的标注「（未提供）」。',
      '- 用中文，层级清晰（## 章节 + 要点），体量适中（800~2000 字）。',
      '- 输出纯 Markdown，不要包裹代码块，不要加开头结尾客套话。',
    ].join('\n');
    const user = `以下是待蒸馏的原始记录：\n\n---\n\n${corpus}\n\n---\n\n请输出蒸馏后的 Markdown 文档。`;
    return [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ];
  }

  // ── import：蒸馏（或复用传入 markdown）→ 沉淀进「个人知识库」KB 走正常 RAG ──
  public async importToPersonalKb(opts: {
    markdown?: string;
    sources?: string[];
    files?: string[];
  }): Promise<DistillImportResult> {
    const kb = await this.kbService.getOrCreateByName(PERSONAL_KB_NAME);
    const markdown = opts.markdown && opts.markdown.trim()
      ? opts.markdown.trim()
      : await this.distillToMarkdown(opts);
    if (!markdown) {
      throw new BusinessError(ERROR_CODES.AIB003, { reason: '蒸馏结果为空，无法沉淀进个人知识库' });
    }

    const dateLabel = new Date().toISOString().slice(0, 10);
    const name = `个人经验蒸馏 ${dateLabel}.md`;
    const doc = await this.docService.createMarkdownDocumentWithContent(kb.id, { name, content: markdown });

    // 解析：markdown 提取器把正文写入 parsedText
    await this.docService.parseDocument(doc.id, (abs: string) => this.markdownExtractor.extract(abs));

    // 分块 + 向量化：走正常 RAG 检索链路
    const text = await this.docService.getParsedText(doc.id);
    let charCount = text?.length ?? 0;
    if (text && text.trim()) {
      const chunks = await this.chunkService.chunkDocument(String(kb.id), doc.id, text);
      await this.embeddingService.embedChunks(String(kb.id), chunks);
    }
    log.info({ kbId: kb.id, docId: doc.id, charCount }, '个人经验蒸馏已沉淀进个人知识库');
    return { kbId: kb.id, docId: doc.id, title: name, charCount };
  }
}
