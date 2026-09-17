import { useState, useRef, useCallback, useEffect } from 'react';
import { RefreshCw, Link as LinkIcon, Pencil, Eye } from 'lucide-react';
import { cn } from '@/utils/cn';
import { fileExt, isEditableExt } from '@/utils/fileExt';
import { Button } from '@/components/ui/Button/Button';
import { EmptyState } from '@/components/ui/EmptyState/EmptyState';
import { DocumentEditor } from '../DocumentEditor/DocumentEditor';
import { PdfPreview } from './PdfPreview/PdfPreview';
import { DocxPreview } from './DocxPreview/DocxPreview';
import { MarkdownPreview } from './MarkdownPreview/MarkdownPreview';
import { TextPreview } from './TextPreview/TextPreview';
import { ImagePreview } from './ImagePreview/ImagePreview';
import { VideoPreview } from './VideoPreview/VideoPreview';
import { BinaryPreview } from './BinaryPreview/BinaryPreview';
import type { Preview } from '@/types';

export interface FilePreviewProps {
  /** 当前文档 id（来自 FileTree 选中节点映射的 docId） */
  docId: string;
  /** 当前知识库 id */
  kbId: string;
  /**
   * 进入文档时的初始视图模式；新建文档自动进入编辑，默认预览。
   * 切换文档时按该值复位，避免编辑态跨文档串台。
   */
  initialMode?: 'preview' | 'edit';
  /** 深链目标页（来自 ?page=<n>）；>=1 时预览自动滚动到该页（I02） */
  scrollToPage?: number;
  /**
   * 文档解析状态；'parsing' 展示骨架，'failed'/'unsupported' 展示错误占位。
   * 与领域模型 DocumentStatus 对齐（含 indexed），indexed 视为已完成解析。
   */
  parseStatus: 'pending' | 'parsing' | 'indexed' | 'parsed' | 'failed' | 'unsupported';
  /** 知识库是否只读（影响「重新蒸馏 / 引用」等写操作可用性） */
  isReadonly?: boolean;
  /** 点击「智能蒸馏 / 馆长寄语」触发（I10），打开 CostConfirmDialog */
  onRequestDistill?: () => void;
  /** 选中文本后「引用到问答」触发（I14），跳转 /chat */
  onCite?: (range: { startPage: number; text: string }) => void;
  /** 预览数据（来自 documentApi.getPreview）；未选中文档时为 null */
  preview?: Preview | null;
  /** 预览加载中 */
  isPreviewLoading?: boolean;
  /** 重试预览 */
  onPreviewRetry?: () => void;
}

export function FilePreview({
  docId,
  kbId,
  initialMode = 'preview',
  scrollToPage,
  parseStatus,
  isReadonly = false,
  onRequestDistill,
  onCite,
  preview,
  isPreviewLoading = false,
  onPreviewRetry,
}: FilePreviewProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  /** 预览 / 编辑 模式切换 */
  const [mode, setMode] = useState<'preview' | 'edit'>(initialMode);

  const editable = isEditableExt(preview?.fileName ? fileExt(preview.fileName) : null);
  // 切换文档时按 initialMode 复位，避免带着上一篇的编辑态跨文档串台
  useEffect(() => {
    setMode(initialMode);
  }, [docId, initialMode]);

  // 深链定位：进入后滚动到指定页
  useEffect(() => {
    if (scrollToPage && contentRef.current) {
      const pageEl = contentRef.current.querySelector(`[data-page="${scrollToPage}"]`);
      if (pageEl) {
        pageEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  }, [scrollToPage]);

  // 按扩展名分发预览
  const renderPreview = () => {
    if (!preview) return null;

    switch (preview.previewType) {
      case 'pdf':
        return <PdfPreview preview={preview} />;
      case 'docx':
        return <DocxPreview preview={preview} />;
      case 'markdown':
        return <MarkdownPreview preview={preview} />;
      case 'text':
        return <TextPreview preview={preview} />;
      case 'image':
        return <ImagePreview preview={preview} />;
      case 'video':
        return <VideoPreview preview={preview} />;
      case 'binary':
        return <BinaryPreview preview={preview} />;
      default:
        return null;
    }
  };

  // 解析中 / 预览加载中 状态（区分显示，方便定位问题）
  if (parseStatus === 'parsing' || isPreviewLoading) {
    const isDocParsing = parseStatus === 'parsing';
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8">
        <svg className="h-8 w-8 animate-spin text-primary" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
          <polyline points="23 4 23 10 17 10" />
          <path d="M20.49 15a9 9 0 1 1-2.12-9.36" />
        </svg>
        <span className="text-body-sm text-text-secondary">
          {isDocParsing ? '文档解析中…' : '预览加载中…'}
        </span>
        {/* 卡死提示：文档解析超过阈值时给出刷新入口 */}
        {isDocParsing && onPreviewRetry && (
          <Button variant="ghost" size="xs" onClick={onPreviewRetry} className="mt-1">
            <RefreshCw size={14} className="shrink-0" />
            刷新状态
          </Button>
        )}
      </div>
    );
  }

  // 解析失败
  if (parseStatus === 'failed') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8">
        <EmptyState
          icon={<svg className="h-8 w-8 text-error" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>}
          title="解析失败"
          description="该文件无法解析，可能是格式损坏或受保护"
          action={onPreviewRetry ? (
            <Button variant="outline" size="sm" onClick={onPreviewRetry}>
              <RefreshCw size={14} className="shrink-0" />
              重试解析
            </Button>
          ) : undefined}
          className="py-6"
        />
      </div>
    );
  }

  // 不支持的格式
  if (parseStatus === 'unsupported') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8">
        <EmptyState
          icon={<LinkIcon size={32} className="text-text-tertiary" />}
          title="无法预览"
          description="该文件格式暂不支持在线预览"
          className="py-6"
        />
      </div>
    );
  }

  // 正常预览
  return (
    <div
      ref={contentRef}
      className={cn(
        'flex h-full flex-1 flex-col overflow-auto bg-bg p-4',
        'max-w-[820px]'
      )}
    >
      {/* 工具栏 */}
      <div className="mb-3 flex items-center gap-2">
        <span className="text-body font-medium text-text-primary">
          {preview?.fileName ?? '文档预览'}
        </span>
        {preview && preview.fileSize != null && (
          <span className="text-caption text-text-tertiary">
            ({formatBytes(preview.fileSize)})
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          {/* 编辑入口。仅文本类文件显示；只读库下禁用并给出原因，
              避免用户点进去才发现不能保存。 */}
          {editable && mode === 'preview' && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => setMode('edit')}
              disabled={isReadonly}
              title={isReadonly ? '当前知识库为只读模式，无法编辑' : '编辑此文件'}
            >
              <Pencil size={14} className="shrink-0" />
              编辑
            </Button>
          )}
          {mode === 'edit' && (
            <Button variant="ghost" size="xs" onClick={() => setMode('preview')}>
              <Eye size={14} className="shrink-0" />
              预览
            </Button>
          )}
          {onRequestDistill && mode === 'preview' && (
            <Button variant="ghost" size="xs" onClick={onRequestDistill}>
              <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <path d="M12 2L2 7l10 5 10-5-10-5z"/>
                <path d="M2 17l10 5 10-5"/>
                <path d="M2 12l10 5 10-5"/>
              </svg>
              智能蒸馏
            </Button>
          )}
          {onPreviewRetry && mode === 'preview' && (
            <Button variant="ghost" size="xs" onClick={onPreviewRetry}>
              <RefreshCw size={14} className="shrink-0" />
              刷新
            </Button>
          )}
        </div>
      </div>

      {/* 主体：预览 / 编辑 */}
      <div className="min-h-0 flex-1 overflow-hidden rounded-md border border-border bg-surface">
        {mode === 'edit' ? (
          <DocumentEditor
            docId={docId}
            isReadonly={isReadonly}
            onSaved={onPreviewRetry}
          />
        ) : (
          renderPreview()
        )}
      </div>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

FilePreview.displayName = 'FilePreview';
