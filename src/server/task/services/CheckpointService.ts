// src/server/task/services/CheckpointService.ts
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { BusinessError, ExternalFailureError, ERROR_CODES, CHECKPOINT_FORMAT_VERSION, logger } from '../../common/index';

interface CheckpointEnvelope {
  version: number;
  checksum: string;
  data: unknown;
}

export class CheckpointService {
  private readonly checkpointsDir: string;

  public constructor(tasksDir: string) {
    this.checkpointsDir = path.join(tasksDir, 'checkpoints');
    try {
      fs.mkdirSync(this.checkpointsDir, { recursive: true });
    } catch {
      // 目录已存在时忽略
    }
  }

  /** 原子写入 checkpoint 文件（写临时文件 → rename） */
  public save(taskId: string, data: object, version: number): string {
    const filePath = this.filePath(taskId);
    const envelope: CheckpointEnvelope = {
      version,
      checksum: '',
      data,
    };
    const payload = JSON.stringify(envelope, null, 2);
    envelope.checksum = this.computeChecksum(payload);

    const tmpPath = filePath + '.tmp';
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(envelope, null, 2), 'utf8');
      fs.renameSync(tmpPath, filePath);
    } catch (err) {
      try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
      throw new ExternalFailureError(ERROR_CODES.TSF001, { taskId, operation: 'save' });
    }
    return filePath;
  }

  /** 读取 + 校验 checksum + 版本检查 */
  public load(taskId: string): unknown {
    const filePath = this.filePath(taskId);
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, 'utf8');
    } catch {
      throw new BusinessError(ERROR_CODES.TSB009, { taskId });
    }

    let envelope: CheckpointEnvelope;
    try {
      envelope = JSON.parse(raw) as CheckpointEnvelope;
    } catch {
      throw new ExternalFailureError(ERROR_CODES.TSF002, { taskId });
    }

    // checksum 校验
    const { checksum, ...rest } = envelope;
    const expected = this.computeChecksum(JSON.stringify(rest, null, 2));
    if (checksum !== expected) {
      throw new ExternalFailureError(ERROR_CODES.TSF002, { taskId, detail: 'checksum mismatch' });
    }

    // 版本校验
    if (envelope.version !== CHECKPOINT_FORMAT_VERSION) {
      throw new BusinessError(ERROR_CODES.TSB006, {
        taskId,
        expected: CHECKPOINT_FORMAT_VERSION,
        actual: envelope.version,
      });
    }

    return envelope.data;
  }

  /** 删除 checkpoint 文件 */
  public discard(taskId: string): void {
    const filePath = this.filePath(taskId);
    try {
      fs.unlinkSync(filePath);
    } catch {
      // 文件不存在时静默忽略
    }
  }

  /** 清理过期 checkpoint 文件 */
  public gc(olderThanMs: number): number {
    let cleaned = 0;
    try {
      const files = fs.readdirSync(this.checkpointsDir);
      const cutoff = Date.now() - olderThanMs;
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        const filePath = path.join(this.checkpointsDir, file);
        try {
          const stat = fs.statSync(filePath);
          if (stat.mtimeMs < cutoff) {
            fs.unlinkSync(filePath);
            cleaned++;
          }
        } catch {
          // 单文件清理失败不中断
        }
      }
    } catch {
      // 目录读取失败静默忽略
    }
    return cleaned;
  }

  private filePath(taskId: string): string {
    return path.join(this.checkpointsDir, `${taskId}.json`);
  }

  private computeChecksum(content: string): string {
    return crypto.createHash('sha256').update(content).digest('hex');
  }
}
