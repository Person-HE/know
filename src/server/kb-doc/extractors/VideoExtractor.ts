// src/server/kb-doc/extractors/VideoExtractor.ts
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { logger } from '../../common/index';
import type { IContentExtractor, ExtractResult } from './IContentExtractor';

const execFileAsync = promisify(execFile);

/**
 * 视频探测（ffprobe-static，不转码）+ 首帧抽取（fluent-ffmpeg）。
 * duration_ms/width/height/codec 落库；首帧经 thumbnail 目录缓存。
 */
export class VideoExtractor implements IContentExtractor {
  public readonly supportedExts = ['mp4', 'mov', 'mkv', 'webm', 'avi', 'ts'] as const;
  public readonly isFallback = false;

  /** 首帧抽取到目标路径；依赖系统 ffmpeg，缺失时仅告警失败（fail-soft） */
  public async extractFirstFrame(absPath: string, thumbPath: string): Promise<boolean> {
    try {
      const ffmpeg = (await import('fluent-ffmpeg')).default;
      const outDir = require('node:path').dirname(thumbPath);
      await new Promise<void>((resolve, reject) => {
        ffmpeg(absPath)
          .on('end', () => resolve())
          .on('error', reject)
          .screenshots({ timemarks: [0.5], filename: require('node:path').basename(thumbPath), folder: outDir });
      });
      return true;
    } catch (err) {
      logger.warn({ err, path: absPath }, '首帧抽取失败（可能未安装 ffmpeg）');
      return false;
    }
  }

  public async extract(absPath: string): Promise<ExtractResult> {
    const { ffprobePath } = await import('ffprobe-static');
    const { stdout } = await execFileAsync(ffprobePath, [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      absPath,
    ]);
    const probe = JSON.parse(stdout) as {
      format?: { duration?: string; bit_rate?: string };
      streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number }>;
    };
    const videoStream = probe.streams?.find((s) => s.codec_type === 'video');
    const durationMs = probe.format?.duration ? Math.round(Number(probe.format.duration) * 1000) : null;
    return {
      text: null,
      durationMs,
      width: videoStream?.width ?? null,
      height: videoStream?.height ?? null,
      metadata: {
        codec: videoStream?.codec_name,
        bitrate: probe.format?.bit_rate ? Number(probe.format.bit_rate) : undefined,
        extractor: 'Video',
      },
    };
  }
}