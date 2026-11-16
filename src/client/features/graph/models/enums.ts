// src/client/features/graph/models/enums.ts
// 说明：本文件在 2026-11-09 源码恢复过程中缺失，此处按 graph/api.ts 的类型导入契约重建。
// 这些均为 `import type` 用的纯类型，运行时会被擦除，定义以覆盖调用点为准。

export type SystemNodeType =
  | 'concept'
  | 'principle'
  | 'method'
  | 'evidence'
  | 'person'
  | 'org'
  | 'event'
  | 'artifact'
  | 'goal'
  | 'constraint'
  | 'risk'
  | 'unknown';

export type SystemNodeEvidenceRole = 'support' | 'contrary' | 'nuance' | 'source';

export type SystemNodeLinkRelation =
  | 'derive'
  | 'support'
  | 'contrary'
  | 'relate'
  | 'compose'
  | 'instance';
