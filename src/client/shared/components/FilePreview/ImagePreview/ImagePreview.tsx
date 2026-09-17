import { useState, useRef } from 'react';
import type { ImagePreview as ImagePreviewData } from '@/shared/types';
import { cn } from '@/shared/utils/cn';

export interface ImagePreviewProps {
  preview: ImagePreviewData;
}

export function ImagePreview({ preview }: ImagePreviewProps) {
  const [scale, setScale] = useState(1);
  const containerRef = useRef<HTMLDivElement>(null);

  const handleDoubleClick = () => {
    setScale((prev) => (prev === 1 ? 1.5 : 1));
  };

  // 缩放比例运行时计算，无法 Tailwind
  const style = scale !== 1 ? { transform: `scale(${scale})` } : undefined;

  return (
    <div
      ref={containerRef}
      className={cn(
        'flex h-full flex-col items-center justify-center overflow-auto p-4',
        'transition-transform duration-fast ease-out'
      )}
      onDoubleClick={handleDoubleClick}
    >
      {preview.contentUrl ? (
        <img
          src={preview.contentUrl}
          alt={preview.fileName}
          className={cn(
            'max-h-full max-w-full object-contain',
            'rounded-md shadow-sm'
          )}
          style={style}
        />
      ) : (
        <div className="flex h-64 w-full items-center justify-center rounded-md border border-dashed border-border">
          <span className="text-caption text-text-tertiary">图片加载中…</span>
        </div>
      )}
      <div className="mt-2 flex items-center gap-3 text-caption text-text-tertiary">
        {preview.width != null && preview.height != null && (
          <span>{preview.width} × {preview.height}</span>
        )}
        {scale !== 1 && (
          <button
            onClick={() => setScale(1)}
            className="text-text-link hover:underline"
          >
            重置缩放
          </button>
        )}
        {preview.ocrApplied && (
          <span className="rounded bg-info-100 px-1.5 py-0.5 text-caption text-info-700">
            OCR
          </span>
        )}
      </div>
    </div>
  );
}

ImagePreview.displayName = 'ImagePreview';
