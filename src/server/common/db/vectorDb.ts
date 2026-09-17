// src/server/common/db/vectorDb.ts
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import path from 'node:path';
import fs from 'node:fs';
import { KB_DATA_DIR } from '../constants/limits';
import { ExternalFailureError } from '../errors/ExternalFailureError';
import { ERROR_CODES } from '../errors/errorCodes';

let vectorDb: Database.Database | null = null;

/**
 * 加载 sqlite-vec 扩展并校验 vec_version() 可用。
 * 失败抛 SYSF010，由调用方转译为向量库 down。
 */
function loadVecExtension(db: Database.Database): void {
  sqliteVec.load(db);
  const row = db.prepare('SELECT vec_version() AS v').get() as
    | { v: string }
    | undefined;
  if (row === undefined || typeof row.v !== 'string' || row.v.length === 0) {
    throw new Error('sqlite-vec 扩展加载后未返回有效 vec_version()');
  }
}

/** 获取（懒创建）向量库单例，与 knowledge.db 物理隔离。 */
export function getVectorDb(): Database.Database {
  if (vectorDb === null) {
    try {
      fs.mkdirSync(KB_DATA_DIR, { recursive: true });
    } catch {
      // 交由后续 prepare 抛错
    }
    const storage = path.join(KB_DATA_DIR, 'vectors.db');
    vectorDb = new Database(storage);
    try {
      loadVecExtension(vectorDb);
    } catch (err) {
      vectorDb.close();
      vectorDb = null;
      throw new ExternalFailureError(ERROR_CODES.SYSF010, {
        reason: err instanceof Error ? err.message : 'unknown',
      });
    }
  }
  return vectorDb;
}

/** 向量库探活。失败直接向上抛（SYSF010 已在内层转译）。 */
export async function pingVectorDb(): Promise<boolean> {
  const db = getVectorDb();
  db.prepare('SELECT vec_version() AS v').get();
  return true;
}
