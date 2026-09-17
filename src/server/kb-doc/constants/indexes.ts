// src/server/kb-doc/constants/indexes.ts
/**
 * 全部索引唯一真源（v2.0：迁移与模型共用，禁止两侧各自魔改）。
 */

export interface IndexDef {
  readonly table: string;
  readonly name: string;
  readonly columns: readonly string[];
  readonly unique?: boolean;
  readonly title: string;
  readonly rationale: string;
}

export const INDEXES: readonly IndexDef[] = [
  {
    table: 'knowledge_base',
    name: 'ix_kb_created',
    columns: ['created_at'],
    title: '知识库按创建时间排序',
    rationale: '知识库列表默认排序',
  },
  {
    table: 'document',
    name: 'uq_document_kb_path',
    columns: ['kb_id', 'rel_path'],
    unique: true,
    title: '知识库内路径唯一',
    rationale: '导入幂等/扫描去重：(kbId, relPath) 精确匹配',
  },
  {
    table: 'document',
    name: 'ix_document_mtime',
    columns: ['kb_id', 'mtime_ms'],
    title: '变更时间排序（changed）',
    rationale: 'F-001 按"变更"降序分页；changedSince/Until 区间过滤',
  },
  {
    table: 'document',
    name: 'ix_document_created',
    columns: ['kb_id', 'created_at'],
    title: '创建时间排序（created）',
    rationale: 'F-001 按"创建"降序分页',
  },
  {
    table: 'document',
    name: 'ix_document_status',
    columns: ['kb_id', 'status'],
    title: '解析状态过滤',
    rationale: 'F-001 状态筛选（pending/parsing/failed）',
  },
  {
    table: 'document_meta',
    name: 'ix_doc_meta_default',
    columns: ['kb_id', 'meta_key', 'sort_no'],
    title: '元数据列默认排序',
    rationale: '标题/摘要/标签列排序与筛选',
  },
];

/** 迁移用：按表名取全部索引 */
export function indexesForTable(table: string): readonly IndexDef[] {
  return INDEXES.filter((i) => i.table === table);
}

/** 索引名唯一预检（迁移执行前调用） */
export function assertIndexNamesUnique(): void {
  const seen = new Set<string>();
  for (const i of INDEXES) {
    if (seen.has(i.name)) {
      throw new Error(`duplicate index name: ${i.name}`);
    }
    seen.add(i.name);
  }
}