// src/server/common/providers/registry.ts
import type { IKbReadonlyResolver } from './IKbReadonlyResolver';
import type { ITaskStatsProvider } from './ITaskStatsProvider';
import type { IImportTaskGateway } from './IImportTaskGateway';

/**
 * 依赖倒置注册表。业务模块（kb-doc / task）在 bootstrap.ts 装配阶段反向注册实现，
 * common 通过 getter 取用，既不 import 业务模块也不因业务模块缺席而崩溃（返回 null 安全降级）。
 */

let readonlyResolver: IKbReadonlyResolver | null = null;
let taskStatsProvider: ITaskStatsProvider | null = null;
let importTaskGateway: IImportTaskGateway | null = null;

export function registerKbReadonlyResolver(resolver: IKbReadonlyResolver): void {
  readonlyResolver = resolver;
}

export function getKbReadonlyResolver(): IKbReadonlyResolver | null {
  return readonlyResolver;
}

export function registerTaskStatsProvider(provider: ITaskStatsProvider): void {
  taskStatsProvider = provider;
}

export function getTaskStatsProvider(): ITaskStatsProvider | null {
  return taskStatsProvider;
}

export function registerImportTaskGateway(gateway: IImportTaskGateway): void {
  importTaskGateway = gateway;
}

export function getImportTaskGateway(): IImportTaskGateway | null {
  return importTaskGateway;
}