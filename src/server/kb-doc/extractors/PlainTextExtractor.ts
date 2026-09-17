// src/server/kb-doc/extractors/PlainTextExtractor.ts
import { createReadStream, openSync, readSync, closeSync } from 'node:fs';
import type { IContentExtractor, ExtractResult } from './IContentExtractor';

/** 纯文本按流读取（上限 200MB 截断；UTF-8 宽容解码，失败回落 latin1） */
export const PLAIN_TEXT_MAX_BYTES = 200 * 1024 * 1024;

const TEXT_EXTS = [
  'txt', 'log', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'yml', 'yaml', 'ini', 'conf', 'env', 'bat', 'cmd',
  'ps1', 'sh', 'sql', 'js', 'ts', 'jsx', 'tsx', 'py', 'java', 'c', 'cpp', 'h', 'cs', 'go', 'rs', 'rb',
  'php', 'html', 'htm', 'css', 'scss', 'vue', 'svelte', 'lock', 'gitignore', 'dockerfile', 'toml',
] as const;

export class PlainTextExtractor implements IContentExtractor {
  public readonly supportedExts = TEXT_EXTS;
  public readonly isFallback = false;

  public async extract(absPath: string): Promise<ExtractResult> {
    const encoding = detectEncoding(absPath);
    const text = await readTruncated(absPath, encoding);
    return { text, metadata: { encoding, extractor: 'PlainText' } };
  }
}

function detectEncoding(absPath: string): 'utf-8' | 'latin1' {
  const fd = openSync(absPath, 'r');
  try {
    const head = Buffer.alloc(4096);
    const n = readSync(fd, head, 0, head.length, 0);
    const decoded = head.subarray(0, n).toString('utf-8');
    return decoded.includes('\uFFFD') ? 'latin1' : 'utf-8';
  } finally {
    closeSync(fd);
  }
}

function readTruncated(absPath: string, encoding: 'utf-8' | 'latin1'): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let truncated = false;
    const stream = createReadStream(absPath, { encoding });
    stream.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, encoding) : chunk;
      if (total + buf.length > PLAIN_TEXT_MAX_BYTES) {
        chunks.push(buf.subarray(0, PLAIN_TEXT_MAX_BYTES - total));
        truncated = true;
        stream.destroy();
        return;
      }
      chunks.push(buf);
      total += buf.length;
    });
    stream.on('close', () => {
      if (truncated) {
        resolve(Buffer.concat(chunks).toString() + '\n…[已截断]');
      } else {
        resolve(Buffer.concat(chunks).toString());
      }
    });
    stream.on('error', reject);
  });
}