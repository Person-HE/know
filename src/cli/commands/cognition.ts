// src/cli/commands/cognition.ts
// 个人认知：创建/列表/删除 + 采集/精炼/草稿/确认/拒绝/缺口聚类。
import type { CommandDef } from '../types';
import { emit, printLine, asArray, asRecord, s } from '../output';
import {
  ctxFlag,
  ctxBool,
  ctxNum,
  requireString,
  requireYes,
  optionalInt,
  queryString,
} from '../helpers';
import type { ApiClient } from '../http';

const COGNITION_SOURCES = [
  'manual',
  'conversation',
  'document',
  'feedback',
  'cross_app',
  'capture',
] as const;
const REFINE_GOALS = ['boundary', 'evidence', 'phrasing', 'done'] as const;

const jsonFlag = [{ name: 'json', type: 'boolean' as const, desc: '输出完整 JSON' }];

async function cmdCogCreate(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const content = requireString(
    ctxFlag(ctx, 'content') ?? ctx.positionals.join(' ').trim(),
    '--content <认知内容>',
  );
  const res = await client.api('POST', '/cognitions', { content });
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(`cogId=${s(r.id)} category=${s(r.category)} domain=${s(r.domain)}`);
  });
  return 0;
}

async function cmdCogList(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const q = queryString({
    page: optionalInt(ctxNum(ctx, 'page'), 'page', { min: 1 }) ?? 1,
    pageSize:
      optionalInt(ctxNum(ctx, 'page-size'), 'page-size', { min: 1, max: 200, default: 20 }) ?? 20,
  });
  const res = await client.api('GET', `/cognitions${q}`);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const rec = asRecord(d);
    const rows = asArray(rec.items ?? d);
    printLine('cogId\tcategory\tdomain\tcontent');
    for (const it of rows) {
      const r = asRecord(it);
      printLine(`${s(r.id)}\t${s(r.category)}\t${s(r.domain)}\t${s(r.content).slice(0, 60)}`);
    }
  });
  return 0;
}

async function cmdCogDelete(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const cogId = requireString(
    ctx.positionals[0] ?? ctxFlag(ctx, 'cog-id'),
    'kb cog delete <cogId> --yes',
  );
  requireYes(ctx, `即将删除认知碎片 ${cogId}。确认请加 --yes。`);
  await client.api('DELETE', `/cognitions/${encodeURIComponent(cogId)}`);
  const asJson = ctxBool(ctx, 'json');
  if (asJson) {
    process.stdout.write(JSON.stringify({ deleted: true, cogId }, null, 2) + '\n');
  } else {
    printLine(`deleted cogId=${cogId}`);
  }
  return 0;
}

async function cmdCogCapture(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const clue = requireString(
    ctxFlag(ctx, 'clue') ?? ctx.positionals.join(' ').trim(),
    '--clue <线索>',
  );
  const body: Record<string, unknown> = { clue };
  const source = ctxFlag(ctx, 'source');
  if (source !== undefined) {
    if (!(COGNITION_SOURCES as readonly string[]).includes(source)) {
      throw new Error(`--source 仅支持 ${COGNITION_SOURCES.join(' | ')}`);
    }
    body.source = source;
  }
  const res = await client.api('POST', '/cognitions/capture', body);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

async function cmdCogRefine(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const cogId = requireString(ctxFlag(ctx, 'cog-id') ?? ctx.positionals[0], '--cog-id <id>');
  const answer = requireString(
    ctxFlag(ctx, 'answer') ?? ctx.positionals.slice(1).join(' ').trim(),
    '--answer <回答>',
  );
  const body: Record<string, unknown> = { cogId, answer };
  const goal = ctxFlag(ctx, 'goal');
  if (goal !== undefined) {
    if (!(REFINE_GOALS as readonly string[]).includes(goal)) {
      throw new Error(`--goal 仅支持 ${REFINE_GOALS.join(' | ')}`);
    }
    body.goal = goal;
  }
  const res = await client.api('POST', '/cognitions/refine', body);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

async function cmdCogDraft(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const cogId = requireString(ctx.positionals[0] ?? ctxFlag(ctx, 'cog-id'), 'kb cog draft <cogId>');
  const res = await client.api('POST', `/cognitions/draft/${encodeURIComponent(cogId)}`, {});
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

async function cmdCogConfirm(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const cogId = requireString(
    ctx.positionals[0] ?? ctxFlag(ctx, 'cog-id'),
    'kb cog confirm <cogId>',
  );
  const res = await client.api(
    'POST',
    `/cognitions/draft/${encodeURIComponent(cogId)}/confirm`,
    {},
  );
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

async function cmdCogReject(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const cogId = requireString(
    ctx.positionals[0] ?? ctxFlag(ctx, 'cog-id'),
    'kb cog reject <cogId>',
  );
  const body: Record<string, unknown> = {};
  const reason = ctxFlag(ctx, 'reason');
  if (reason !== undefined) body.reason = reason;
  const res = await client.api(
    'POST',
    `/cognitions/draft/${encodeURIComponent(cogId)}/reject`,
    body,
  );
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

async function cmdCogCluster(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const res = await client.api('POST', '/cognitions/cluster', {});
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

export const cognitionCommands: CommandDef[] = [
  {
    id: 'cog.create',
    path: ['cog', 'create'],
    group: 'cognition',
    summary: '手动创建一条认知碎片',
    http: 'POST /api/v1/cognitions',
    positionals: [{ name: 'content', desc: '认知内容（也可用 --content）' }],
    flags: [
      ...jsonFlag,
      { name: 'content', type: 'string', desc: '内容 <=10000 字' },
    ],
    examples: ['kb cog create --content "本地知识库优先保证可检索性" --json'],
    run: cmdCogCreate,
  },
  {
    id: 'cog.list',
    path: ['cog', 'list'],
    group: 'cognition',
    summary: '认知碎片列表',
    http: 'GET /api/v1/cognitions',
    flags: [
      ...jsonFlag,
      { name: 'page', type: 'number', default: '1', desc: '页码' },
      { name: 'page-size', type: 'number', default: '20', desc: '每页条数' },
    ],
    examples: ['kb cog list --json'],
    run: cmdCogList,
  },
  {
    id: 'cog.delete',
    path: ['cog', 'delete'],
    group: 'cognition',
    summary: '删除认知碎片',
    http: 'DELETE /api/v1/cognitions/:cogId',
    positionals: [{ name: 'cogId', required: true, desc: '认知 id' }],
    flags: [
      ...jsonFlag,
      { name: 'yes', type: 'boolean', desc: '跳过确认' },
    ],
    examples: ['kb cog delete COG1 --yes'],
    run: cmdCogDelete,
  },
  {
    id: 'cog.capture',
    path: ['cog', 'capture'],
    group: 'cognition',
    summary: '从线索唤醒认知引导（M9 采集入口）',
    http: 'POST /api/v1/cognitions/capture',
    positionals: [{ name: 'clue', desc: '线索文本（也可用 --clue）' }],
    flags: [
      ...jsonFlag,
      { name: 'clue', type: 'string', desc: '线索 <=4000 字' },
      { name: 'source', type: 'string', enum: [...COGNITION_SOURCES], desc: '来源类型' },
    ],
    examples: [
      'kb cog capture --clue "上次做检索时分块策略怎么选" --source conversation --json',
    ],
    run: cmdCogCapture,
  },
  {
    id: 'cog.refine',
    path: ['cog', 'refine'],
    group: 'cognition',
    summary: '对采集回答继续精细化',
    http: 'POST /api/v1/cognitions/refine',
    positionals: [{ name: 'cogId', desc: '认知 id' }],
    flags: [
      ...jsonFlag,
      { name: 'cog-id', type: 'string', desc: '认知 id' },
      { name: 'answer', type: 'string', desc: '本轮回答 <=2000 字' },
      { name: 'goal', type: 'string', enum: [...REFINE_GOALS], desc: '细化目标' },
    ],
    examples: ['kb cog refine --cog-id COG1 --answer "分块 512/50 重叠" --goal evidence --json'],
    run: cmdCogRefine,
  },
  {
    id: 'cog.draft',
    path: ['cog', 'draft'],
    group: 'cognition',
    summary: '对认知碎片生成提炼草稿',
    http: 'POST /api/v1/cognitions/draft/:cogId',
    positionals: [{ name: 'cogId', required: true, desc: '认知 id' }],
    flags: jsonFlag,
    examples: ['kb cog draft COG1 --json'],
    run: cmdCogDraft,
  },
  {
    id: 'cog.confirm',
    path: ['cog', 'confirm'],
    group: 'cognition',
    summary: '确认认知草稿',
    http: 'POST /api/v1/cognitions/draft/:cogId/confirm',
    positionals: [{ name: 'cogId', required: true, desc: '认知 id' }],
    flags: jsonFlag,
    examples: ['kb cog confirm COG1 --json'],
    run: cmdCogConfirm,
  },
  {
    id: 'cog.reject',
    path: ['cog', 'reject'],
    group: 'cognition',
    summary: '拒绝认知草稿（可回炉）',
    http: 'POST /api/v1/cognitions/draft/:cogId/reject',
    positionals: [{ name: 'cogId', required: true, desc: '认知 id' }],
    flags: [
      ...jsonFlag,
      { name: 'reason', type: 'string', desc: '拒绝/回炉理由 <=4000 字' },
    ],
    examples: ['kb cog reject COG1 --reason "证据不足" --json'],
    run: cmdCogReject,
  },
  {
    id: 'cog.cluster',
    path: ['cog', 'cluster'],
    group: 'cognition',
    summary: '认知缺口聚类',
    http: 'POST /api/v1/cognitions/cluster',
    flags: jsonFlag,
    examples: ['kb cog cluster --json'],
    run: cmdCogCluster,
  },
];
