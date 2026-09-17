// src/server/common/constants/mimeTypes.ts

/** 扩展名（小写，含点）→ MIME 类型映射 */
const MIME_MAP: Readonly<Record<string, string>> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.zip': 'application/zip',
};

/** 可在应用内直接预览的类型集合 */
const PREVIEWABLE = new Set<string>([
  'text/plain', 'text/markdown', 'text/csv', 'application/json', 'application/xml',
  'text/html', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp',
  'image/svg+xml',
]);

/** 根据扩展名返回 MIME 类型，未知返回 application/octet-stream */
export function mimeOf(extOrFileName: string): string {
  const lower = extOrFileName.toLowerCase();
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.')) : lower;
  return MIME_MAP[ext] ?? 'application/octet-stream';
}

/** 是否可在应用内预览 */
export function isPreviewable(mime: string): boolean {
  return PREVIEWABLE.has(mime);
}
