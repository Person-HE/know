// src/server/kb-doc/services/PreviewService.ts
import path from 'node:path';
import fs from 'node:fs';
import { marked } from 'marked';
import { BusinessError, ERROR_CODES } from '../../common/index';
import { DocumentMetaRepository } from '../repositories/DocumentMetaRepository';
import { KB_CHART_DOC_ID, SYS_META_TITLE } from '../types';
import { kbRootDir } from '../constants/knowledgeBase';
import { DocumentService } from './DocumentService';
import { KnowledgeBaseService } from './KnowledgeBaseService';
import type { PreviewDto, PreviewType } from '../dto/DocumentDto';

/** 预览文本截断（展示用，不影响落库全文） */
const PREVIEW_TEXT_MAX_CHARS = 16 * 1024;

/**
 * 预览服务（v1：只读 HTML 渲染；不落盘不改文档）。
 * chart 文档（kb_chart）读元数据 filePath 指向的 html 文件；普通文档渲染解析文本。
 */
export class PreviewService {
  public constructor(
    private readonly docService: DocumentService,
    private readonly kbService: KnowledgeBaseService,
    private readonly metaRepo: DocumentMetaRepository,
  ) {}

  /** 生成预览 HTML（前端 iframe 内嵌渲染） */
  public async getPreviewHtml(docId: string, previewType: PreviewType = 'text'): Promise<string> {
    if (docId === KB_CHART_DOC_ID) {
      return this.renderChartPreview();
    }
    const doc = await this.docService.getByIdOrThrow(docId);
    if (doc.docType === 'dir') {
      throw new BusinessError(ERROR_CODES.KBB409, { reason: 'directory' });
    }
    const kb = await this.kbService.getByIdOrThrow(doc.kbId);
    const titleMeta = await this.metaRepo.findByDocAndKey(docId, SYS_META_TITLE);
    const title = titleMeta?.value ?? doc.name;
    const header = `<header><h2>${escapeHtml(title)}</h2><p class="meta">${escapeHtml(doc.relPath)} · ${doc.status}</p></header>`;

    if (doc.status === 'pending' || doc.status === 'parsing') {
      return document(header + '<p class="status">文档解析中，请稍后刷新预览。</p>', '解析中');
    }
    if (doc.status === 'failed') {
      return document(
        header + `<p class="status">解析失败（${escapeHtml(doc.parseErrorCode ?? '未知原因')}）</p>`,
        '解析失败',
      );
    }

    const text = doc.parsedText ?? '';
    const truncated = text.length > PREVIEW_TEXT_MAX_CHARS;
    const bodyRaw = text.slice(0, PREVIEW_TEXT_MAX_CHARS);
    const footerBits: string[] = [];
    if (doc.pageCount !== null) footerBits.push(`${doc.pageCount} 页`);
    if (doc.durationMs !== null) footerBits.push(`${(doc.durationMs / 1000).toFixed(1)}s`);
    footerBits.push(`${formatSize(Number(doc.sizeBytes))}`);
    const footer =
      truncated || footerBits.length > 0
        ? `<footer>${truncated ? '内容过长已截断 · ' : ''}${footerBits.join(' · ')}</footer>`
        : '';

    // 按文件类型分发渲染：Markdown → HTML，其余保留纯文本 <pre>（避免把源码当 HTML 渲染）。
    // previewType 已由外层 getPreviewDto 按扩展名推导，此处做二次分流。
    let bodyHtml: string;
    if (previewType === 'markdown') {
      try {
        bodyHtml = `<div class="md-body">${renderMarkdown(bodyRaw)}</div>`;
      } catch {
        // marked 抛错时降级为纯文本，不影响其他预览类型
        bodyHtml = `<pre>${escapeHtml(bodyRaw)}</pre>`;
      }
    } else {
      bodyHtml = `<pre>${escapeHtml(bodyRaw)}</pre>`;
    }
    return document(header + bodyHtml + footer, title, previewType);
  }

  /**
   * 预览 DTO（前端 FilePreview 所需的契约对象）。
   * 正文以 base64 data URL 内嵌于 contentUrl，避免 iframe 因无法携带
   * X-KB-Local-Token 头而被 localTokenMiddleware 拦截（见 app.ts 槽位 4）。
   */
  public async getPreviewDto(docId: string): Promise<PreviewDto> {
    const doc = await this.docService.getByIdOrThrow(docId);
    if (doc.docType === 'dir') {
      throw new BusinessError(ERROR_CODES.KBB409, { reason: 'directory' });
    }
    const previewType = extToPreviewType(doc.ext);
    const html = await this.getPreviewHtml(docId, previewType);
    const contentUrl = `data:text/html;base64,${Buffer.from(html, 'utf-8').toString('base64')}`;
    const base = { docId: doc.id, fileName: doc.name, fileSize: Number(doc.sizeBytes) };

    switch (previewType) {
      case 'pdf':
        return { ...base, previewType, contentUrl, pageCount: doc.pageCount ?? 0 };
      case 'docx':
        return { ...base, previewType, contentUrl, pageCount: doc.pageCount ?? null };
      case 'markdown':
        return { ...base, previewType, contentUrl };
      case 'text':
        return {
          ...base,
          previewType,
          contentUrl,
          encoding: 'utf-8',
          truncated: (doc.parsedText?.length ?? 0) > PREVIEW_TEXT_MAX_CHARS,
        };
      case 'image':
        return { ...base, previewType, contentUrl, width: doc.width ?? 0, height: doc.height ?? 0, ocrApplied: false };
      case 'video':
        return {
          ...base,
          previewType,
          contentUrl,
          durationMs: doc.durationMs ?? 0,
          width: doc.width ?? null,
          height: doc.height ?? null,
          codec: null,
          thumbnailUrl: null,
        };
      case 'binary':
        return { ...base, previewType, message: '暂不支持预览的文件类型', sha256: '' };
    }
  }

  private async renderChartPreview(): Promise<string> {
    const row = await this.metaRepo.findByDocAndKey(KB_CHART_DOC_ID, KB_CHART_DOC_ID);
    if (!row?.filePath) {
      throw new BusinessError(ERROR_CODES.KBB404, { reason: 'chart 尚未生成' });
    }
    const kb = await this.kbService.getByIdOrThrow(row.kbId);
    const root = kbRootDir(kb.name);
    const abs = path.join(root, ...row.filePath.split('/'));
    if (!fs.existsSync(abs)) {
      throw new BusinessError(ERROR_CODES.KBB404, { reason: 'chart 文件缺失' });
    }
    const html = await fs.promises.readFile(abs, 'utf-8');
    // 独立 iframe 沙箱：不注入 app 样式，仅兜底基础排版
    return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><style>body{margin:0;font-family:system-ui,sans-serif}canvas{max-width:100%}</style></head><body>${html}</body></html>`;
  }
}

/** 把 Markdown 文本渲染为 HTML；内部用 marked，异常时抛错由调用方降级 */
function renderMarkdown(src: string): string {
  // 关闭自动链接（避免正文内 URL 被渲染成 <a> 后打乱预览布局）
  marked.setOptions({ gfm: true, breaks: false });
  return marked.parse(String(src)) as string;
}

// ── 工具 ─────────────────────────────────────────────────────────────────────
function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 由文件扩展名推导预览类型（与前端 PreviewType 对齐） */
function extToPreviewType(ext: string): PreviewType {
  const e = ext.toLowerCase().replace(/^\./, '');
  if (e === 'md' || e === 'markdown') return 'markdown';
  if (e === 'pdf') return 'pdf';
  if (e === 'docx' || e === 'doc') return 'docx';
  if (['txt', 'text', 'log', 'csv', 'json', 'yml', 'yaml'].includes(e)) return 'text';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].includes(e)) return 'image';
  if (['mp4', 'webm', 'mov', 'mkv', 'avi'].includes(e)) return 'video';
  return 'binary';
}

function document(body: string, title: string, previewType: PreviewType = 'text'): string {
  // Markdown 内容自带结构，改用 prose 排版；其他类型（text/pdf/docx）保留紧凑 pre 布局
  const isMarkdown = previewType === 'markdown';
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
body{margin:0;font-family:system-ui,sans-serif;color:#1f2328;background:#fff;padding:16px}
h2{margin:0 0 4px;font-size:16px}p.meta{color:#636c74;font-size:12px;margin:0 0 12px}
footer{color:#8a919a;font-size:12px;border-top:1px solid #e2e5e9;margin-top:12px;padding-top:8px}
p.status{color:#8a5a00;background:#fff7e0;padding:10px 12px;border-radius:6px;font-size:13px}
${isMarkdown
  ? `.md-body{font-size:14px;line-height:1.75}
.md-body h1,.md-body h2,.md-body h3,.md-body h4{margin:1em 0 .4em;font-weight:600}
.md-body h1{font-size:1.6em;border-bottom:1px solid #e5e7eb;padding-bottom:.2em}
.md-body h2{font-size:1.3em;border-bottom:1px solid #f3f4f6;padding-bottom:.2em}
.md-body p{margin:.6em 0}
.md-body ul,.md-body ol{padding-left:1.6em;margin:.4em 0}
.md-body li{margin:.2em 0}
.md-body code{background:#f3f4f6;padding:.15em .4em;border-radius:4px;font-size:.88em;font-family:ui-monospace,monospace}
.md-body pre{background:#1f2937;color:#f3f4f8;padding:12px 16px;border-radius:8px;overflow-x:auto;margin:.8em 0}
.md-body pre code{background:transparent;padding:0;color:inherit}
.md-body blockquote{border-left:3px solid #6366f1;padding-left:12px;margin:.6em 0;color:#6b7280}
.md-body table{border-collapse:collapse;width:100%;margin:.8em 0;font-size:.9em}
.md-body th,.md-body td{border:1px solid #e5e7eb;padding:6px 10px;text-align:left}
.md-body th{background:#f9fafb;font-weight:600}
.md-body a{color:#6366f1;text-decoration:none}
.md-body a:hover{text-decoration:underline}
.md-body img{max-width:100%;border-radius:6px}`
  : `pre{white-space:pre-wrap;word-break:break-word;font-size:13px;line-height:1.6}`}
</style></head><body><main>${body}</main></body></html>`;
}