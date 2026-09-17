import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/Button/Button';
import { formatBytes } from '@/utils/formatBytes';
import type { ReactNode } from 'react';

export interface DiskWarningBannerProps {
  freeBytes: number;
  onIgnore?: () => void;
  children?: ReactNode;
}

export function DiskWarningBanner({
  freeBytes,
  onIgnore,
  children,
}: DiskWarningBannerProps) {
  const freeMB = Math.round(freeBytes / 1024 / 1024);

  return (
    <div
      className="flex h-10 items-center gap-3 border-l-4 border-warning bg-warning-50 px-4"
      role="alert"
      aria-live="polite"
    >
      <AlertTriangle className="h-5 w-5 shrink-0 text-warning" />
      <span className="flex-1 text-body-sm text-warning-800">
        磁盘空间不足，剩余{' '}
        <span className="font-semibold">{formatBytes(freeBytes)}</span>
      </span>
      {onIgnore && (
        <Button
          variant="ghost"
          size="xs"
          onClick={onIgnore}
          className="text-warning-700 hover:text-warning-900"
        >
          忽略
        </Button>
      )}
      {children}
    </div>
  );
}

DiskWarningBanner.displayName = 'DiskWarningBanner';
