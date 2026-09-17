import type { MarkdownPreview as MarkdownPreviewData } from '@/shared/types';

export interface MarkdownPreviewProps {
  preview: MarkdownPreviewData;
}

/** 将 data:text/html;base64,... 解码为 UTF-8 HTML 字符串，供 srcDoc 使用 */
function decodeHtmlDataUrl(url: string): string | undefined {
  const prefix = 'data:text/html;base64,';
  if (!url.startsWith(prefix)) return undefined;
  try {
    const bin = atob(url.slice(prefix.length));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return undefined;
  }
}

export function MarkdownPreview({ preview }: MarkdownPreviewProps) {
  const html = preview.contentUrl ? decodeHtmlDataUrl(preview.contentUrl) : undefined;
  return (
    <div className="h-full p-4">
      {html ? (
        <iframe
          srcDoc={html}
          style={{ width: '100%', height: '100%' }}
          className="border-0"
          title={`${preview.fileName} 预览`}
        />
      ) : preview.contentUrl ? (
        <iframe
          src={preview.contentUrl}
          style={{ width: '100%', height: '100%' }}
          className="border-0"
          title={`${preview.fileName} 预览`}
        />
      ) : (
        <div className="rounded border border-dashed border-border p-8 text-center text-caption text-text-tertiary">
          Markdown 内容暂不可用
        </div>
      )}
    </div>
  );
}

MarkdownPreview.displayName = 'MarkdownPreview';
