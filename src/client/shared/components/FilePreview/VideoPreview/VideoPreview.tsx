import type { VideoPreview as VideoPreviewData } from '@/shared/types';

export interface VideoPreviewProps {
  preview: VideoPreviewData;
}

export function VideoPreview({ preview }: VideoPreviewProps) {
  return (
    <div className="flex h-full flex-col items-center justify-center p-4">
      {preview.contentUrl ? (
        <video
          src={preview.contentUrl}
          controls
          className="max-h-full max-w-full rounded-md shadow-sm"
          style={{ maxWidth: preview.width ? `${preview.width}px` : '100%' }}
        >
          您的浏览器不支持视频播放
        </video>
      ) : (
        <div className="flex h-64 w-full items-center justify-center rounded-md border border-dashed border-border">
          <span className="text-caption text-text-tertiary">视频内容加载中…</span>
        </div>
      )}
      <div className="mt-2 flex items-center gap-3 text-caption text-text-tertiary">
        {preview.width != null && preview.height != null && (
          <span>{preview.width} × {preview.height}</span>
        )}
        {preview.durationMs != null && (
          <span>
            {Math.floor(preview.durationMs / 60000)}:{String(Math.floor((preview.durationMs % 60000) / 1000)).padStart(2, '0')}
          </span>
        )}
        {preview.codec && (
          <span>格式：{preview.codec}</span>
        )}
      </div>
    </div>
  );
}

VideoPreview.displayName = 'VideoPreview';
