import type { PdfPreview as PdfPreviewData } from '@/shared/types';

export interface PdfPreviewProps {
  preview: PdfPreviewData;
}

export function PdfPreview({ preview }: PdfPreviewProps) {
  return (
    <div className="flex h-full flex-col">
      {preview.contentUrl ? (
        <iframe
          src={preview.contentUrl}
          className="h-full w-full border-0"
          title={`${preview.fileName} 预览`}
        />
      ) : (
        <div className="flex h-full items-center justify-center">
          <span className="text-caption text-text-tertiary">PDF 内容加载中…</span>
        </div>
      )}
      {preview.pageCount != null && preview.pageCount > 0 && (
        <div className="shrink-0 border-t border-border bg-surface px-3 py-2 text-caption text-text-tertiary">
          共 {preview.pageCount} 页
        </div>
      )}
    </div>
  );
}

PdfPreview.displayName = 'PdfPreview';
