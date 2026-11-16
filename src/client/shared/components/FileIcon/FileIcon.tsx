import { File, Folder, Loader2 } from 'lucide-react';
import { cn } from '@/shared/utils/cn';

export interface FileIconProps {
  ext: string | null;
  /** 与领域模型 DocumentStatus 对齐（含 indexed），并兼容历史取值与后端 null */
  status?: 'pending' | 'parsing' | 'indexed' | 'failed' | 'parsed' | 'unsupported' | null;
  size?: 'sm' | 'md';
}

const extIcons: Record<string, string> = {
  pdf: '📄',
  docx: '📝',
  doc: '📝',
  txt: '📃',
  md: '📋',
  jpg: '🖼️',
  jpeg: '🖼️',
  png: '🖼️',
  gif: '🖼️',
  bmp: '🖼️',
  mp4: '🎬',
  mov: '🎬',
  avi: '🎬',
  mp3: '🎵',
  wav: '🎵',
};

export function FileIcon({ ext, status = 'parsed', size = 'sm' }: FileIconProps) {
  const iconSize = size === 'sm' ? 'h-4 w-4' : 'h-5 w-5';

  if (!ext) {
    return (
      <Folder
        className={cn(iconSize, 'shrink-0 text-primary')}
      />
    );
  }

  // Parsing 状态显示旋转图标
  if (status === 'parsing') {
    return (
      <Loader2
        className={cn(iconSize, 'shrink-0 animate-spin text-primary')}
      />
    );
  }

  // Failed 状态显示红色图标
  if (status === 'failed') {
    return (
      <File
        className={cn(iconSize, 'shrink-0 text-error')}
      />
    );
  }

  // Unsupported 状态显示灰色图标
  if (status === 'unsupported') {
    return (
      <File
        className={cn(iconSize, 'shrink-0 text-text-tertiary')}
      />
    );
  }

  // 正常状态按扩展名显示
  const lowerExt = ext.toLowerCase();
  const icon = extIcons[lowerExt];

  if (icon) {
    return <span className={cn('text-base', size === 'sm' ? 'leading-4' : 'leading-5')}>{icon}</span>;
  }

  return <File className={cn(iconSize, 'shrink-0 text-text-tertiary')} />;
}

FileIcon.displayName = 'FileIcon';
