import type { TextPreview as TextPreviewData } from '@/shared/types';
import { cn } from '@/shared/utils/cn';

export interface TextPreviewProps {
  preview: TextPreviewData;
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

export function TextPreview({ preview }: TextPreviewProps) {
  const html = preview.contentUrl ? decodeHtmlDataUrl(preview.contentUrl) : undefined;
  return (
    <div className="h-full overflow-auto p-4">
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
        <pre className={cn(
          'font-mono text-caption whitespace-pre-wrap break-words',
          'text-text-secondary'
        )}>
          文本内容加载中…
        </pre>
      )}
      {preview.truncated && (
        <div className="mt-2 text-caption text-text-tertiary italic">
          内容已截断，原始文件编码：{preview.encoding}
        </div>
      )}
    </div>
  );
}

TextPreview.displayName = 'TextPreview';
