import { Copy } from 'lucide-react';
import type { BinaryPreview } from '@/types';
import { Button } from '@/components/ui/Button/Button';
import { cn } from '@/utils/cn';

export interface BinaryPreviewProps {
  preview: BinaryPreview;
}

export function BinaryPreview({ preview }: BinaryPreviewProps) {
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(preview.sha256);
    } catch {
      // ignore
    }
  };

  return (
    <div className={cn('flex h-full flex-col p-4')}>
      <div className="mb-4 text-body-sm text-text-secondary">
        该文件格式不支持在线预览，可下载后查看。
      </div>
      <div className="space-y-2 rounded-md bg-bg-secondary p-3 text-caption">
        <div className="flex items-center justify-between">
          <span className="text-text-tertiary">文件名</span>
          <span className="text-text-primary">{preview.fileName}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-text-tertiary">大小</span>
          <span className="text-text-primary">
            {preview.fileSize != null
              ? formatBytes(preview.fileSize)
              : '未知'}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-text-tertiary">SHA-256</span>
          <div className="flex items-center gap-1">
            <span className="max-w-[200px] truncate font-mono text-text-primary">
              {preview.sha256.slice(0, 16)}…
            </span>
            <Button
              variant="ghost"
              size="xs"
              onClick={handleCopy}
              aria-label="复制哈希"
            >
              <Copy size={12} />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

BinaryPreview.displayName = 'BinaryPreview';
