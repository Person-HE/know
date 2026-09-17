// src/server/common/db/sequelize.ts
import { Sequelize } from 'sequelize';
import path from 'node:path';
import fs from 'node:fs';
import { KB_DATA_DIR } from '../constants/limits';

let sequelizeInstance: Sequelize | null = null;
let pragmasApplied = false;

/**
 * 连接建立后执行 PRAGMA，确保 WAL / 并发安全 / 外键约束 / 同步策略。
 * 经 sequelize 的 afterConnect 钩子触发（SQLite 单连接，仅执行一次）。
 */
async function applyPragmas(sequelize: Sequelize): Promise<void> {
  await sequelize.query('PRAGMA journal_mode=WAL;');
  await sequelize.query('PRAGMA busy_timeout=5000;');
  await sequelize.query('PRAGMA foreign_keys=ON;');
  await sequelize.query('PRAGMA synchronous=NORMAL;');
}

function createSequelize(): Sequelize {
  const dbDir = KB_DATA_DIR;
  try {
    fs.mkdirSync(dbDir, { recursive: true });
  } catch {
    // 目录创建失败交由后续 query 抛错，由调用方转译为 SYSF001
  }
  const storage = path.join(dbDir, 'knowledge.db');
  const instance = new Sequelize({
    dialect: 'sqlite',
    storage,
    logging: false,
  });
  instance.addHook('afterConnect', async () => {
    if (pragmasApplied) return;
    await applyPragmas(instance);
    pragmasApplied = true;
  });
  return instance;
}

/** 获取（懒创建）Sequelize 单例。禁止在模块顶层调用。 */
export function getSequelize(): Sequelize {
  if (sequelizeInstance === null) {
    sequelizeInstance = createSequelize();
  }
  return sequelizeInstance;
}

/** 关闭连接并释放单例。测试与进程退出时调用。 */
export async function closeSequelize(): Promise<void> {
  if (sequelizeInstance !== null) {
    await sequelizeInstance.close();
    sequelizeInstance = null;
    pragmasApplied = false;
  }
}

/** 关系库探活。失败直接向上抛（调用方据结果判定 down/degraded）。 */
export async function pingDb(): Promise<boolean> {
  const seq = getSequelize();
  await seq.query('SELECT 1');
  return true;
}
