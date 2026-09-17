// src/server/common/crypto/hash.ts
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { ValidationError } from '../errors/ValidationError';
import { BusinessError } from '../errors/BusinessError';
import { ExternalFailureError } from '../errors/ExternalFailureError';
import { ERROR_CODES } from '../errors/errorCodes';
import { logger } from '../logger/logger';
import { redactPath } from '../utils/redact';
import { MAX_FILE_SIZE_BYTES } from '../constants/limits';

/**
 * SHA-256 流式哈希服务。内存占用恒定 1MB（highWaterMark），与文件大小无关，
 * 满足 2GB 上限不 OOM（风险#1）。结果 64 位小写十六进制。
 */
export class HashService {
  public async hashFile(absPath: string): Promise<string> {
    if (typeof absPath !== 'string' || absPath.length === 0 || !path.isAbsolute(absPath)) {
      throw new ValidationError(ERROR_CODES.SYSP002, { arg: 'absPath' });
    }

    let st: fs.Stats;
    try {
      st = await fs.promises.stat(absPath);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'ENOENT') {
        throw new BusinessError(ERROR_CODES.SYSB405, { path: redactPath(absPath) });
      }
      throw new ExternalFailureError(ERROR_CODES.SYSF003, { path: redactPath(absPath) });
    }

    if (!st.isFile()) {
      throw new BusinessError(ERROR_CODES.SYSB003, { reason: '目标不是普通文件' });
    }
    if (st.size > MAX_FILE_SIZE_BYTES) {
      throw new BusinessError(ERROR_CODES.SYSB003, { reason: '文件超过 2GB 上限', size: st.size });
    }
    if (st.size > 100 * 1024 * 1024) {
      logger.debug({ path: redactPath(absPath), size: st.size }, '开始计算大文件哈希');
    }

    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(absPath, { highWaterMark: 1024 * 1024 });
    try {
      await pipeline(stream, hash);
    } catch (err) {
      logger.error({ err, path: redactPath(absPath) }, '文件哈希计算失败');
      throw new ExternalFailureError(ERROR_CODES.SYSF009, { path: redactPath(absPath) });
    } finally {
      stream.destroy();
    }

    const digest = hash.digest('hex');
    if (st.size > 100 * 1024 * 1024) {
      logger.debug({ path: redactPath(absPath) }, '大文件哈希计算完成');
    }
    return digest;
  }
}
