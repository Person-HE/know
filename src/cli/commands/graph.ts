// src/cli/commands/graph.ts
// 知识图谱：生成/读取/导出/边增删改。
import fs from 'node:fs';
import path from 'node:path';

import type { CommandDef } from '../types';
import { emit, printLine, asRecord, s } from '../output';
import {
  ctxFlag,
  ctxBool,
  ctxNum,
  requireKbId,
  requireString,
  optionalInt,
  optionalFloat,
  queryString,
} from '../helpers';
import type { ApiClient } from '../http';

const RELATION_TYPES = [
  'cites',
  'extends',
  'contrasts',
  'supports',
  'prerequisite',
  'same_topic',
  'data_source',
  'related',
] as const;

const EDGE_ORIGINS = ['ai', 'manual'] as const;
const EXPORT_FORMATS = ['json', 'dot', 'csv'] as const;

const kbFlags = [
  { name: 'kb-name', type: 'string' as const, desc: '知识库名称' },
  { name: 'kb-id', type: 'string' as const, desc: '知识库 id' },
  { name: 'json', type: 'boolean' as const, desc: '输出完整 JSON' },
];

async function cmdGraphGenerate(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const body: Record<string, unknown> = {
    fullRebuild: ctxBool(ctx, 'full-rebuild'),
  };
  const topM = optionalInt(ctxNum(ctx, 'top-m'), 'top-m', { min: 1, max: 500, default: 50 });
  if (topM !== undefined) body.topM = topM;
  const sim = optionalFloat(ctxNum(ctx, 'sim-threshold'), 'sim-threshold', {
    min: 0,
    max: 1,
    default: 0.3,
  });
  if (sim !== undefined) body.simThreshold = sim;
  const conf = optionalFloat(ctxNum(ctx, 'min-confidence'), 'min-confidence', {
    min: 0,
    max: 1,
    default: 0.5,
  });
  if (conf !== undefined) body.minConfidence = conf;

  const res = await client.api('POST', `/knowledge-bases/${kbId}/graph`, body);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(`taskId=${s(r.taskId)} kbId=${kbId}`);
  });
  return 0;
}

async function cmdGraphData(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const conf = optionalFloat(ctxNum(ctx, 'min-confidence'), 'min-confidence', {
    min: 0,
    max: 1,
    default: 0,
  });
  const q = queryString({ minConfidence: conf });
  const res = await client.api('GET', `/knowledge-bases/${kbId}/graph${q}`);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    const nodes = r.nodes;
    const edges = r.edges;
    printLine(`nodes=${Array.isArray(nodes) ? nodes.length : s(r.nodeCount)}`);
    printLine(`edges=${Array.isArray(edges) ? edges.length : s(r.edgeCount)}`);
  });
  return 0;
}

async function cmdGraphExport(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const format = ctxFlag(ctx, 'format') ?? 'json';
  if (!(EXPORT_FORMATS as readonly string[]).includes(format)) {
    throw new Error(`--format 仅支持 ${EXPORT_FORMATS.join(' | ')}`);
  }
  const conf = optionalFloat(ctxNum(ctx, 'min-confidence'), 'min-confidence', {
    min: 0,
    max: 1,
    default: 0,
  });
  const q = queryString({ format, minConfidence: conf });
  const res = await client.api('GET', `/knowledge-bases/${kbId}/graph/export${q}`);
  const envelope = res.data as { data?: unknown };
  const d = envelope?.data;

  const out = ctxFlag(ctx, 'output-file');
  if (out) {
    const abs = path.resolve(out);
    const text =
      format === 'dot' || format === 'csv'
        ? typeof d === 'string'
          ? d
          : JSON.stringify(asRecord(d).content ?? d, null, 2)
        : JSON.stringify(d ?? {}, null, 2);
    fs.writeFileSync(abs, text.endsWith('\n') ? text : `${text}\n`, 'utf8');
    printLine(`written ${abs}`);
    return 0;
  }

  if (format === 'dot' || format === 'csv') {
    const text = typeof d === 'string' ? d : s(asRecord(d).content ?? d);
    process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
  } else {
    process.stdout.write(JSON.stringify(d ?? {}, null, 2) + '\n');
  }
  return 0;
}

interface EdgeOp {
  op: 'add' | 'update' | 'delete';
  sourceDocId?: string;
  targetDocId?: string;
  relationType?: string;
  relationDesc?: string;
  confidence?: number;
  origin?: string;
  edgeId?: string;
}

function requireRelation(
  v: string | undefined,
  flag: string,
): (typeof RELATION_TYPES)[number] {
  const value = requireString(v, `--${flag} <relationType>`);
  if (!(RELATION_TYPES as readonly string[]).includes(value)) {
    throw new Error(`--${flag} 仅支持：${RELATION_TYPES.join(' | ')}`);
  }
  return value as (typeof RELATION_TYPES)[number];
}

async function cmdGraphEdgeAdd(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const sourceDocId = requireString(
    ctxFlag(ctx, 'source') ?? ctxFlag(ctx, 'source-doc-id'),
    '--source <docId>',
  );
  const targetDocId = requireString(
    ctxFlag(ctx, 'target') ?? ctxFlag(ctx, 'target-doc-id'),
    '--target <docId>',
  );
  const relationType = requireRelation(
    ctxFlag(ctx, 'relation') ?? ctxFlag(ctx, 'relation-type'),
    'relation',
  );
  const op: EdgeOp = {
    op: 'add',
    sourceDocId,
    targetDocId,
    relationType,
    relationDesc: ctxFlag(ctx, 'desc') ?? '',
  };
  const conf = optionalFloat(ctxNum(ctx, 'confidence'), 'confidence', {
    min: 0,
    max: 1,
    default: 1,
  });
  if (conf !== undefined) op.confidence = conf;
  const origin = ctxFlag(ctx, 'origin') ?? 'manual';
  if (!(EDGE_ORIGINS as readonly string[]).includes(origin)) {
    throw new Error(`--origin 仅支持 ${EDGE_ORIGINS.join(' | ')}`);
  }
  op.origin = origin;

  const res = await client.api('PATCH', `/knowledge-bases/${kbId}/graph/edges`, {
    operations: [op],
  });
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    printLine(JSON.stringify(asRecord(d), null, 2));
  });
  return 0;
}

async function cmdGraphEdgeUpdate(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const edgeId = requireString(ctxFlag(ctx, 'edge-id'), '--edge-id <id>');
  const op: EdgeOp = { op: 'update', edgeId };
  const relation = ctxFlag(ctx, 'relation') ?? ctxFlag(ctx, 'relation-type');
  if (relation !== undefined) op.relationType = requireRelation(relation, 'relation');
  const desc = ctxFlag(ctx, 'desc');
  if (desc !== undefined) op.relationDesc = desc;
  const conf = ctxNum(ctx, 'confidence');
  if (conf !== undefined) {
    op.confidence = optionalFloat(conf, 'confidence', { min: 0, max: 1 });
  }
  if (
    op.relationType === undefined &&
    op.relationDesc === undefined &&
    op.confidence === undefined
  ) {
    throw new Error('至少提供 --relation / --desc / --confidence 之一');
  }
  const res = await client.api('PATCH', `/knowledge-bases/${kbId}/graph/edges`, {
    operations: [op],
  });
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

async function cmdGraphEdgeDelete(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const edgeId = requireString(ctxFlag(ctx, 'edge-id'), '--edge-id <id>');
  const res = await client.api(
    'DELETE',
    `/knowledge-bases/${kbId}/graph/edges/${encodeURIComponent(edgeId)}`,
  );
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

async function cmdGraphEdgeBatch(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const file = requireString(ctxFlag(ctx, 'file'), '--file <operations.json>');
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) throw new Error(`文件不存在：${abs}`);
  const raw = fs.readFileSync(abs, 'utf8');
  const parsed = JSON.parse(raw) as unknown;
  const operations = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { operations?: unknown[] }).operations)
      ? (parsed as { operations: unknown[] }).operations
      : null;
  if (!operations || operations.length === 0) {
    throw new Error('文件应为操作数组，或含 operations 数组的对象');
  }
  if (operations.length > 100) {
    throw new Error('单次批量最多 100 条操作');
  }
  const res = await client.api('PATCH', `/knowledge-bases/${kbId}/graph/edges`, { operations });
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

export const graphCommands: CommandDef[] = [
  {
    id: 'graph.generate',
    path: ['graph', 'generate'],
    group: 'graph',
    summary: '触发图谱生成/增量更新',
    description:
      'fullRebuild=true 全量重建；topM 控制每文档候选邻居数；simThreshold 相似度阈值；minConfidence 入库置信度下限。',
    http: 'POST /api/v1/knowledge-bases/:kbId/graph',
    flags: [
      ...kbFlags,
      { name: 'full-rebuild', type: 'boolean', desc: '全量重建（默认增量）' },
      { name: 'top-m', type: 'number', default: '50', desc: '每文档候选邻居数 1-500' },
      { name: 'sim-threshold', type: 'number', default: '0.3', desc: '相似度阈值 0-1' },
      { name: 'min-confidence', type: 'number', default: '0.5', desc: '边置信度下限 0-1' },
    ],
    examples: [
      'kb graph generate --kb-name 论文库',
      'kb graph generate --kb-name 论文库 --full-rebuild --top-m 80 --sim-threshold 0.25 --json',
    ],
    run: cmdGraphGenerate,
  },
  {
    id: 'graph.data',
    path: ['graph', 'data'],
    group: 'graph',
    summary: '读取图谱节点与边',
    http: 'GET /api/v1/knowledge-bases/:kbId/graph',
    flags: [
      ...kbFlags,
      { name: 'min-confidence', type: 'number', default: '0', desc: '过滤低于该置信度的边 0-1' },
    ],
    examples: ['kb graph data --kb-name 论文库 --min-confidence 0.4 --json'],
    run: cmdGraphData,
  },
  {
    id: 'graph.export',
    path: ['graph', 'export'],
    group: 'graph',
    summary: '导出图谱（json / dot / csv）',
    http: 'GET /api/v1/knowledge-bases/:kbId/graph/export',
    flags: [
      ...kbFlags.filter((f) => f.name !== 'json'),
      { name: 'format', type: 'string', enum: [...EXPORT_FORMATS], default: 'json', desc: '导出格式' },
      { name: 'min-confidence', type: 'number', default: '0', desc: '过滤边置信度下限' },
      { name: 'output-file', type: 'string', desc: '写入本地文件而非 stdout' },
      { name: 'json', type: 'boolean', desc: 'json 格式时的显式开关（默认即完整 JSON）' },
    ],
    examples: [
      'kb graph export --kb-name 论文库 --format json',
      'kb graph export --kb-name 论文库 --format dot --output-file ./graph.dot',
    ],
    run: cmdGraphExport,
  },
  {
    id: 'graph.edge.add',
    path: ['graph', 'edge', 'add'],
    group: 'graph',
    summary: '新增一条图谱边',
    http: 'PATCH /api/v1/knowledge-bases/:kbId/graph/edges',
    flags: [
      ...kbFlags,
      { name: 'source', type: 'string', required: true, desc: '源文档 docId' },
      { name: 'target', type: 'string', required: true, desc: '目标文档 docId' },
      { name: 'relation', type: 'string', required: true, enum: [...RELATION_TYPES], desc: '关系类型' },
      { name: 'desc', type: 'string', desc: '关系描述 <=1024' },
      { name: 'confidence', type: 'number', default: '1', desc: '置信度 0-1' },
      { name: 'origin', type: 'string', enum: [...EDGE_ORIGINS], default: 'manual', desc: '来源' },
    ],
    examples: [
      'kb graph edge add --kb-name 论文库 --source DOC1 --target DOC2 --relation cites --desc "方法借鉴" --confidence 0.9',
    ],
    run: cmdGraphEdgeAdd,
  },
  {
    id: 'graph.edge.update',
    path: ['graph', 'edge', 'update'],
    group: 'graph',
    summary: '更新一条图谱边（至少一个字段）',
    http: 'PATCH /api/v1/knowledge-bases/:kbId/graph/edges',
    flags: [
      ...kbFlags,
      { name: 'edge-id', type: 'string', required: true, desc: '边 id' },
      { name: 'relation', type: 'string', enum: [...RELATION_TYPES], desc: '新关系类型' },
      { name: 'desc', type: 'string', desc: '新关系描述' },
      { name: 'confidence', type: 'number', desc: '新置信度 0-1' },
    ],
    examples: [
      'kb graph edge update --kb-name 论文库 --edge-id E1 --relation extends --confidence 0.8',
    ],
    run: cmdGraphEdgeUpdate,
  },
  {
    id: 'graph.edge.delete',
    path: ['graph', 'edge', 'delete'],
    group: 'graph',
    summary: '删除一条图谱边',
    http: 'DELETE /api/v1/knowledge-bases/:kbId/graph/edges/:edgeId',
    flags: [
      ...kbFlags,
      { name: 'edge-id', type: 'string', required: true, desc: '边 id' },
    ],
    examples: ['kb graph edge delete --kb-name 论文库 --edge-id E1 --json'],
    run: cmdGraphEdgeDelete,
  },
  {
    id: 'graph.edge.batch',
    path: ['graph', 'edge', 'batch'],
    group: 'graph',
    summary: '批量图谱边操作（JSON 文件）',
    description:
      '文件内容为操作数组，或 {"operations":[...]}。单条：{"op":"add"|"update"|"delete", ...}，最多 100 条。',
    http: 'PATCH /api/v1/knowledge-bases/:kbId/graph/edges',
    flags: [
      ...kbFlags,
      { name: 'file', type: 'string', required: true, desc: '操作 JSON 文件路径' },
    ],
    examples: ['kb graph edge batch --kb-name 论文库 --file ./edge-ops.json --json'],
    run: cmdGraphEdgeBatch,
  },
];
