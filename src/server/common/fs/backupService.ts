// src/server/common/fs/backupService.ts
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ValidationError } from '../errors/ValidationError';
import { BusinessError } from '../errors/BusinessError';
import { AuthorizationError } from '../errors/AuthorizationError';
import { ExternalFailureError } from '../errors/ExternalFailureError';
import { ERROR_CODES } from '../errors/errorCodes';
import { logger } from '../logger/logger';
import { redactPath } from '../utils/redact';
import { HashService } from '../crypto/hash';
import { DiskGuard } from './diskGuard';
import { SafePath } from './safePath';
import { BACKUP_KEEP_VERSIONS, MAX_FILE_SIZE_BYTES } from '../constants/limits';

/** 备份成功后的结果描述 */
export interface BackupResult {
  /** 备份文件绝对路径，形如 D:\docs\.kb_backup\报告.pdf.20260810_143025_123.bak */
  backupPath: string;
  /** 被备份的原文件绝对路径（realpath 解析后） */
  sourcePath: string;
  /** 备份文件字节数，等于原文件大小 */
  sizeBytes: number;
  /** 原文件 SHA-256（用于 restore 后校验一致性） */
  sourceHash: string;
  /** 备份创建时间 ISO8601 */
  createdAt: string;
  /** 本次轮转中被删除的旧备份绝对路径列表；未触发轮转时为 [] */
  rotatedOut: string[];
}

/** 单个备份版本条目 */
export interface BackupEntry {
  /** 备份文件绝对路径 */
  backupPath: string;
  /** 备份文件名，如 报告.pdf.20260810_143025_123.bak */
  fileName: string;
  /** 从文件名时间戳段解析出的创建时间 ISO8601 */
  createdAt: string;
  /** 文件字节数 */
  sizeBytes: number;
  /** 版本序号：1 = 最新，数字越大越旧 */
  versionIndex: number;
}

/** 还原结果 */
export interface RestoreResult {
  /** 被还原的目标文件绝对路径 */
  restoredPath: string;
  /** 使用的备份绝对路径 */
  fromBackupPath: string;
  /** 还原后文件的 SHA-256，应与备份文件一致 */
  restoredHash: string;
  /** 还原字节数 */
  sizeBytes: number;
  /** 还原完成时间 ISO8601 */
  restoredAt: string;
}

/**
 * 覆盖前自动备份服务。NFR 7.2「覆盖前移入 .kb_backup，保留最近 3 版本」。
 * 备份是复制而非移动；还原是原子三步，且为补偿动作尽最大努力执行。
 */
export class BackupService {
  public constructor(
    private readonly diskGuard: DiskGuard,
    private readonly hashService: HashService,
  ) {}

  // ── public 方法 ──────────────────────────────────────────────────────────

  /** §4.5 覆盖前备份原文件。失败则 reject，调用方必须中止覆盖 */
  public async backupBeforeOverwrite(targetAbsPath: string): Promise<BackupResult> {
    if (
      typeof targetAbsPath !== 'string' || targetAbsPath.length === 0 ||
      !path.isAbsolute(targetAbsPath) || targetAbsPath.length > 260
    ) {
      throw new ValidationError(ERROR_CODES.SYSP002, { arg: 'targetAbsPath' });
    }

    let realSource: string;
    try {
      realSource = await fs.promises.realpath(targetAbsPath);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'ENOENT') {
        throw new BusinessError(ERROR_CODES.SYSB405, { path: redactPath(targetAbsPath) });
      }
      throw new ExternalFailureError(ERROR_CODES.SYSF003, { path: redactPath(targetAbsPath) });
    }

    const st = await fs.promises.stat(realSource);
    if (!st.isFile()) {
      throw new BusinessError(ERROR_CODES.SYSB003, { reason: '目标不是普通文件' });
    }
    if (st.size > MAX_FILE_SIZE_BYTES) {
      throw new BusinessError(ERROR_CODES.SYSB003, { reason: '文件超过 2GB 上限' });
    }

    const backupDir = path.join(path.dirname(realSource), '.kb_backup');
    await this.ensureBackupDir(backupDir);
    await this.diskGuard.assertWritable(backupDir, st.size);

    const sourceHash = await this.hashService.hashFile(realSource);
    const stamp = this.formatStamp(new Date());

    let finalPath = path.join(backupDir, `${path.basename(realSource)}.${stamp}.bak`);
    let tmpPath = `${finalPath}.tmp`;
    for (let tries = 0; tries < 2; tries++) {
      try {
        await fs.promises.copyFile(realSource, tmpPath, fs.constants.COPYFILE_EXCL);
        await this.fsyncFile(tmpPath);
        await fs.promises.rename(tmpPath, finalPath);
        break;
      } catch (err) {
        const code = (err as { code?: string }).code;
        await fs.promises.rm(tmpPath, { force: true }).catch(() => {});
        if (code === 'EEXIST' && tries === 0) {
          // 并发同秒冲突：追加 _1 后缀重试一次
          finalPath = path.join(backupDir, `${path.basename(realSource)}.${stamp}_1.bak`);
          tmpPath = `${finalPath}.tmp`;
          continue;
        }
        throw new ExternalFailureError(ERROR_CODES.SYSF006, { path: redactPath(finalPath) });
      }
    }

    const backupHash = await this.hashService.hashFile(finalPath);
    if (backupHash !== sourceHash) {
      await fs.promises.rm(finalPath, { force: true }).catch(() => {});
      throw new ExternalFailureError(ERROR_CODES.SYSF006, { reason: '备份校验失败' });
    }

    const existing = await this.listBackups(realSource);
    const rotatedOut = await this.rotateBackups(existing, BACKUP_KEEP_VERSIONS);

    logger.info(
      {
        module: 'BackupService',
        source: redactPath(realSource),
        backup: redactPath(finalPath),
        rotated: rotatedOut.length,
      },
      '备份完成',
    );

    return {
      backupPath: finalPath,
      sourcePath: realSource,
      sizeBytes: st.size,
      sourceHash,
      createdAt: new Date().toISOString(),
      rotatedOut,
    };
  }

  /** §4.6 从备份还原（补偿动作）。不删除备份，哈希不一致抛 SYSF007 */
  public async restoreFromBackup(targetAbsPath: string, backupPath: string): Promise<RestoreResult> {
    if (
      typeof targetAbsPath !== 'string' || targetAbsPath.length === 0 ||
      !path.isAbsolute(targetAbsPath) ||
      typeof backupPath !== 'string' || backupPath.length === 0 ||
      !path.isAbsolute(backupPath)
    ) {
      throw new ValidationError(ERROR_CODES.SYSP002, { arg: 'path' });
    }

    const backupDir = path.join(path.dirname(path.resolve(targetAbsPath)), '.kb_backup');
    let realBackup: string;
    try {
      realBackup = await SafePath.assertInside(backupDir, backupPath);
    } catch (err) {
      if (err instanceof AuthorizationError) {
        throw err; // SYSA003 / SYSA004 透传
      }
      if (err instanceof BusinessError && err.code === ERROR_CODES.SYSB405) {
        // 备份目录不存在视为无备份版本
        throw new BusinessError(ERROR_CODES.SYSB406, { reason: '备份目录不存在' });
      }
      throw err;
    }

    // 归属文件名前缀校验
    if (!path.basename(realBackup).startsWith(`${path.basename(targetAbsPath)}.`)) {
      throw new BusinessError(ERROR_CODES.SYSB406, { reason: '备份文件与目标文件不匹配' });
    }

    let bst: fs.Stats;
    try {
      bst = await fs.promises.stat(realBackup);
    } catch {
      throw new BusinessError(ERROR_CODES.SYSB406, { reason: '备份文件不存在' });
    }
    if (!bst.isFile()) {
      throw new BusinessError(ERROR_CODES.SYSB406, { reason: '不是普通文件' });
    }

    const backupHash = await this.hashService.hashFile(realBackup);
    const tmpPath = `${targetAbsPath}.restoring.tmp`;
    try {
      await fs.promises.copyFile(realBackup, tmpPath);
      await this.fsyncFile(tmpPath);
      await fs.promises.rename(tmpPath, targetAbsPath); // Windows 同卷原子覆盖
    } catch (err) {
      logger.error({ err, target: redactPath(targetAbsPath) }, '从备份还原失败');
      throw new ExternalFailureError(ERROR_CODES.SYSF007, { target: redactPath(targetAbsPath) });
    }

    const restoredHash = await this.hashService.hashFile(targetAbsPath);
    if (restoredHash !== backupHash) {
      logger.error(
        { target: redactPath(targetAbsPath), backup: redactPath(realBackup) },
        '还原后校验不一致',
      );
      throw new ExternalFailureError(ERROR_CODES.SYSF007, { reason: '还原后校验不一致' });
    }

    logger.warn(
      { module: 'BackupService', target: redactPath(targetAbsPath), from: redactPath(realBackup) },
      '已从备份还原原文件',
    );

    return {
      restoredPath: path.resolve(targetAbsPath),
      fromBackupPath: realBackup,
      restoredHash,
      sizeBytes: bst.size,
      restoredAt: new Date().toISOString(),
    };
  }

  /** §4.7 列举某目标的全部备份版本（降序，最新在前）。.kb_backup 不存在返回 [] */
  public async listBackups(targetAbsPath: string): Promise<BackupEntry[]> {
    if (
      typeof targetAbsPath !== 'string' || targetAbsPath.length === 0 ||
      !path.isAbsolute(targetAbsPath) || targetAbsPath.length > 260
    ) {
      throw new ValidationError(ERROR_CODES.SYSP002, { arg: 'targetAbsPath' });
    }
    const resolved = path.resolve(targetAbsPath);
    const baseName = path.basename(resolved);
    const backupDir = path.join(path.dirname(resolved), '.kb_backup');

    let names: string[];
    try {
      names = await fs.promises.readdir(backupDir);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'ENOENT') return [];
      throw new ExternalFailureError(ERROR_CODES.SYSF003, { dir: redactPath(backupDir) });
    }

    const pattern = new RegExp(`^${this.escapeRegExp(baseName)}\\.(\\d{8}_\\d{6}_\\d{3})\\.bak$`);
    const entries: BackupEntry[] = [];
    for (const name of names) {
      const m = pattern.exec(name);
      if (m === null) continue;
      const parsed = this.parseStamp(m[1]);
      if (parsed === null) {
        logger.warn({ fileName: name }, '无法解析备份时间戳，已跳过');
        continue;
      }
      const full = path.join(backupDir, name);
      let st: fs.Stats;
      try {
        st = await fs.promises.stat(full);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      entries.push({
        backupPath: full,
        fileName: name,
        createdAt: parsed.toISOString(),
        sizeBytes: st.size,
        versionIndex: 0,
      });
    }

    entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    entries.forEach((e, i) => {
      e.versionIndex = i + 1;
    });
    return entries;
  }

  // ── private 方法 ─────────────────────────────────────────────────────────

  /** §8 #9 生成 yyyyMMdd_HHmmss_SSS 时间戳串 */
  private formatStamp(date: Date): string {
    const p = (n: number, w = 2): string => String(n).padStart(w, '0');
    return (
      `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
      `_${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}` +
      `_${p(date.getMilliseconds(), 3)}`
    );
  }

  /** §8 #10 解析时间戳串为 Date，非法返回 null */
  private parseStamp(stamp: string): Date | null {
    const m = /^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})_(\d{3})$/.exec(stamp);
    if (m === null) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const hh = Number(m[4]);
    const mm = Number(m[5]);
    const ss = Number(m[6]);
    const ms = Number(m[7]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const d = new Date(year, month - 1, day, hh, mm, ss, ms);
    if (Number.isNaN(d.getTime())) return null;
    return d;
  }

  /** §8 #11 转义文件名中的正则元字符 */
  private escapeRegExp(literal: string): string {
    return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /** §8 #12 open → fsync → close，保证数据落盘 */
  private async fsyncFile(absPath: string): Promise<void> {
    // Windows 下 fsync 要求句柄具备写权限；只读 'r' 句柄调用 fd.sync() 会抛 EPERM，
    // 导致 backupBeforeOverwrite / restoreFromBackup 在 Windows 上恒失败（SYSF006/SYSF007）。
    // 实证：node 22 / win32，open('r')+fd.sync() → EPERM；open('r+')+fd.sync() → 成功。
    const fd = await fs.promises.open(absPath, 'r+');
    try {
      await fd.sync();
    } finally {
      await fd.close();
    }
  }

  /** §8 #13 创建 .kb_backup 并尝试设隐藏属性（失败仅 warn） */
  private async ensureBackupDir(backupDir: string): Promise<void> {
    await fs.promises.mkdir(backupDir, { recursive: true });
    if (process.platform === 'win32') {
      await new Promise<void>((resolve) => {
        execFile('attrib', ['+h', backupDir], () => resolve());
      }).catch(() => {});
    }
  }

  /** §8 #14 保留最近 keep 版本，删除多余最旧项，返回被删路径 */
  private async rotateBackups(entries: readonly BackupEntry[], keep: number): Promise<string[]> {
    const rotatedOut: string[] = [];
    if (entries.length <= keep) return rotatedOut;
    for (const old of entries.slice(keep)) {
      try {
        await fs.promises.rm(old.backupPath, { force: true });
        rotatedOut.push(old.backupPath);
      } catch (err) {
        logger.warn({ err, path: redactPath(old.backupPath) }, '删除旧备份失败');
      }
    }
    return rotatedOut;
  }
}
