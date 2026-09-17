// src/server/graph/models/graphEnums.ts
export const RELATION_TYPES = ['cites', 'extends', 'contrasts', 'supports', 'prerequisite', 'same_topic', 'data_source', 'related'] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

export const RELATION_TYPE_LABELS: Readonly<Record<RelationType, string>> = {
  cites: '引用',
  extends: '延续',
  contrasts: '对比',
  supports: '佐证',
  prerequisite: '前置',
  same_topic: '同主题',
  data_source: '数据来源',
  related: '相关',
};

export const RELATION_TYPE_DIRECTED: Readonly<Record<RelationType, boolean>> = {
  cites: true,
  extends: true,
  contrasts: false,
  supports: true,
  prerequisite: true,
  same_topic: false,
  data_source: true,
  related: false,
};

export const RELATION_TYPE_ALIASES: Readonly<Record<string, RelationType>> = {
  '引用': 'cites',
  '参考': 'cites',
  'reference': 'cites',
  '延续': 'extends',
  '扩展': 'extends',
  'extension': 'extends',
  '对比': 'contrasts',
  '比较': 'contrasts',
  'comparison': 'contrasts',
  '佐证': 'supports',
  '支持': 'supports',
  'support': 'supports',
  '前置': 'prerequisite',
  '基础': 'prerequisite',
  'background': 'prerequisite',
  '同主题': 'same_topic',
  'topic': 'same_topic',
  '数据来源': 'data_source',
  '数据源': 'data_source',
  'source': 'data_source',
  '相关': 'related',
  '关联': 'related',
  'relation': 'related',
};

export const EDGE_ORIGINS = ['ai', 'manual'] as const;
export type EdgeOrigin = (typeof EDGE_ORIGINS)[number];
