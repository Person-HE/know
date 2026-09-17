// src/server/common/db/migrator.ts
import { Umzug, SequelizeStorage } from 'umzug';
import { getSequelize } from './sequelize';
import { logger } from '../logger/logger';
import { up as m001Up, down as m001Down } from './migrations/001_init';

/**
 * 模块迁移定义。各业务模块通过 registerMigration 在 bootstrap 阶段注册，
 * runMigrations 将基础迁移 001_init 与全部注册迁移合并执行。
 */
export interface MigrationDef {
  name: string;
  up: (qi: import('sequelize').QueryInterface) => Promise<void>;
  down: (qi: import('sequelize').QueryInterface) => Promise<void>;
}

/** 模块模型初始化器（幂等，Sequelize 内部防重复 init） */
export type ModelInitializer = (sequelize: import('sequelize').Sequelize) => void;

const moduleMigrations: MigrationDef[] = [];
const modelInitializers: ModelInitializer[] = [];

/** 注册模块迁移（bootstrap 阶段调用，重复 name 直接抛错） */
export function registerMigration(def: MigrationDef): void {
  if (moduleMigrations.some((m) => m.name === def.name)) {
    throw new Error(`Migration '${def.name}' already registered`);
  }
  moduleMigrations.push(def);
}

/** 注册模型初始化器；顺序即执行顺序，须在依赖模型初始化之后注册 */
export function registerModelInitializer(fn: ModelInitializer): void {
  modelInitializers.push(fn);
}

/**
 * 初始化全部已注册模型。必须在任何 Repository 访问前调用一次。
 */
export function initializeModels(): void {
  const sequelize = getSequelize();
  for (const fn of modelInitializers) fn(sequelize);
}

/**
 * 运行数据库迁移（001_init + 全部注册迁移）。幂等：已执行的迁移
 * （记录于 SequelizeMeta）不会重复执行。同时完成模型初始化。
 */
export async function runMigrations(): Promise<void> {
  initializeModels();
  const sequelize = getSequelize();
  const umzug = new Umzug({
    migrations: [
      {
        name: '001_init',
        async up({ context }) {
          await m001Up(context);
        },
        async down({ context }) {
          await m001Down(context);
        },
      },
      ...moduleMigrations.map((m) => ({
        name: m.name,
        async up({ context }: { context: import('sequelize').QueryInterface }) {
          await m.up(context);
        },
        async down({ context }: { context: import('sequelize').QueryInterface }) {
          await m.down(context);
        },
      })),
    ],
    context: sequelize.getQueryInterface(),
    storage: new SequelizeStorage({ sequelize }),
    logger,
  });
  await umzug.up();
}