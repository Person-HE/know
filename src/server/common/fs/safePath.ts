// src/server/common/fs/safePath.ts
import fs from 'node:fs';
import path from 'node:path';
import { ValidationError } from '../errors/ValidationError';
import { AuthorizationError } from '../errors/AuthorizationError';
import { BusinessError } from '../errors/BusinessError';
import { ExternalFailureError } from '../errors/ExternalFailureError';
import { ERROR_CODES } from '../errors/errorCodes';
import { logger } from '../logger/logger';
import { redactPath } from '../utils/redact';
import { SAFE_PATH_MAX_LENGTH, SAFE_PATH_MAX_DEPTH } from '../constants/limits';

/**
 * 文件系统边界守门人。唯一负责路径越界（Path Traversal）与符号链接跨界校验。
 * 无状态，全部为静态方法（§4.10）。
 */
export class SafePath {
  /** §4.10 校验 targetPath 是否落在 rootPath 之内，返回真实规范化绝对路径 */
  public static async assertInside(rootPath: string, targetPath: string): Promise<string> {
    // 1. 形参基础校验
    if (
      typeof rootPath !== 'string' || rootPath.length === 0 ||
      typeof targetPath !== 'string' || targetPath.length === 0
    ) {
      throw new ValidationError(ERROR_CODES.SYSP002, { arg: 'path' });
    }
    if (rootPath.includes('\u0000') || targetPath.includes('\u0000') || targetPath.length > SAFE_PATH_MAX_LENGTH) {
      throw new ValidationError(ERROR_CODES.SYSP002, { arg: 'path', reason: '含 NUL 或超长' });
    }
    if (!path.isAbsolute(rootPath)) {
      throw new ValidationError(ERROR_CODES.SYSP002, { arg: 'rootPath' });
    }

    // 2. 拒绝 UNC / 网络路径（不做清单 #4）
    const resolvedTarget = path.isAbsolute(targetPath)
      ? path.resolve(targetPath)
      : path.resolve(path.resolve(rootPath), targetPath);
    if (SafePath.isUncPath(rootPath) || SafePath.isUncPath(resolvedTarget)) {
      throw new AuthorizationError(ERROR_CODES.SYSA003, { reason: 'UNC' });
    }

    const rootResolved = path.resolve(rootPath);
    const targetResolved = resolvedTarget;

    // 3. 阶段一 · 词法校验
    if (!SafePath.isInside(rootResolved, targetResolved)) {
      logger.warn(
        { root: redactPath(rootResolved), target: redactPath(targetResolved) },
        '路径逃逸尝试被拒绝',
      );
      throw new AuthorizationError(ERROR_CODES.SYSA003, { root: redactPath(rootResolved) });
    }

    // 4. root 真实路径
    let rootReal: string;
    try {
      rootReal = await fs.promises.realpath(rootResolved);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'ENOENT') {
        throw new BusinessError(ERROR_CODES.SYSB405, { path: redactPath(rootResolved) });
      }
      throw new ExternalFailureError(ERROR_CODES.SYSF003, { path: redactPath(rootResolved) });
    }

    // 5. 求 target 可解析前缀
    const { existing, tail } = await SafePath.splitExistingPrefix(targetResolved);
    const finalReal =
      tail.length === 0 ? existing : path.join(existing, ...tail);

    // 6. 阶段二 · 物理校验（符号链接跨界）
    if (!SafePath.isInside(rootReal, finalReal)) {
      logger.warn(
        { root: redactPath(rootReal), target: redactPath(finalReal) },
        '符号链接跨界被拒绝',
      );
      throw new AuthorizationError(ERROR_CODES.SYSA004, { root: redactPath(rootReal) });
    }

    return finalReal;
  }

  /** §8 #17 大小写不敏感的路径前缀包含判定（拼 path.sep） */
  private static isInside(root: string, target: string): boolean {
    const r = root.toLowerCase();
    const t = target.toLowerCase();
    if (t === r) return true;
    const sep = path.sep;
    return t.startsWith(r.endsWith(sep) ? r : `${r}${sep}`);
  }

  /** §8 #18 拆分目标路径为「已存在的祖先」+「尚未创建的尾段数组」 */
  private static async splitExistingPrefix(
    absTarget: string,
  ): Promise<{ existing: string; tail: string[] }> {
    let probe = absTarget;
    const tail: string[] = [];
    for (let depth = 0; depth <= SAFE_PATH_MAX_DEPTH; depth++) {
      try {
        const real = await fs.promises.realpath(probe);
        return { existing: real, tail };
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code !== 'ENOENT') {
          // EACCES 等权限问题
          throw new ExternalFailureError(ERROR_CODES.SYSF003, { path: redactPath(probe) });
        }
        const parent = path.dirname(probe);
        if (parent === probe) {
          throw new ValidationError(ERROR_CODES.SYSP002, { reason: '路径层级过深' });
        }
        tail.unshift(path.basename(probe));
        probe = parent;
      }
    }
    throw new ValidationError(ERROR_CODES.SYSP002, { reason: '路径层级过深' });
  }

  /** §8 #19 判断是否 UNC / 网络路径 */
  private static isUncPath(p: string): boolean {
    return p.startsWith('\\\\') || p.startsWith('//');
  }
}
