// src/cli/commands/kb.ts
// 知识库 CRUD 与只读开关。
import type { CommandDef } from '../types';
import { emit, printLine, asRecord, s } from '../output';
import { ctxFlag, ctxBool, resolveKb, requireYes, requireString } from '../helpers';
import type { ApiClient } from '../http';

function textKbList(d: unknown): void {
  const rec = asRecord(d);
  const rows = Array.isArray(d) ? d : Array.isArray(rec.items) ? rec.items : [];
  printLine('kbId\tname\treadonly\tdocs\tsizeBytes\tdescription');
  for (const it of rows) {
    const k = asRecord(it);
    const ro = s(k.isReadonly ?? k.readonly);
    printLine(
      `${s(k.id)}\t${s(k.name)}\t${ro === 'true' ? 'ro' : 'rw'}\t${s(k.docCount, '0')}\t${s(k.totalSizeBytes, '0')}\t${s(k.description)}`,
    );
  }
}

async function cmdKbCreate(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const name = requireString(
    ctx.positionals.join(' ').trim(),
    'kb kb create <名称> [--desc <描述>]',
  );
  const desc = ctxFlag(ctx, 'desc');
  const body: Record<string, unknown> = { name };
  if (desc !== undefined) body.description = desc === '' ? null : desc;
  const res = await client.api('POST', '/knowledge-bases', body);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(`kbId=${s(r.id)} name=${s(r.name)}`);
  });
  return 0;
}

async function cmdKbList(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const res = await client.api('GET', '/knowledge-bases');
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, textKbList);
  return 0;
}

async function cmdKbGet(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kb = await resolveKb(client, ctx);
  const res = await client.api('GET', `/knowledge-bases/${kb.id}`);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(`kbId=${s(r.id)} name=${s(r.name)} readonly=${s(r.isReadonly)}`);
    printLine(`docCount=${s(r.docCount)} totalSizeBytes=${s(r.totalSizeBytes)}`);
    printLine(`description=${s(r.description)}`);
  });
  return 0;
}

async function cmdKbUpdate(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kb = await resolveKb(client, ctx);
  const name = ctxFlag(ctx, 'name');
  const desc = ctxFlag(ctx, 'desc');
  const body: Record<string, unknown> = {};
  if (name !== undefined) body.name = name;
  if (desc !== undefined) body.description = desc === '' ? null : desc;
  if (Object.keys(body).length === 0) {
    throw new Error('至少提供 --name 或 --desc 之一');
  }
  const res = await client.api('PUT', `/knowledge-bases/${kb.id}`, body);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(`kbId=${s(r.id)} name=${s(r.name)} description=${s(r.description)}`);
  });
  return 0;
}

async function cmdKbRemove(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kb = await resolveKb(client, ctx);
  requireYes(
    ctx,
    `即将删除知识库「${kb.name}」（kbId=${kb.id}）及其托管目录。确认请加 --yes 重新执行。`,
  );
  await client.api('DELETE', `/knowledge-bases/${kb.id}`);
  const asJson = ctxBool(ctx, 'json');
  if (asJson) {
    process.stdout.write(
      JSON.stringify({ deleted: true, kbId: kb.id, name: kb.name }, null, 2) + '\n',
    );
  } else {
    printLine(`deleted kbId=${kb.id} name=${kb.name}`);
  }
  return 0;
}

async function cmdKbReadonly(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kb = await resolveKb(client, ctx);
  const on = ctxBool(ctx, 'on');
  const off = ctxBool(ctx, 'off');
  if (on && off) throw new Error('--on 与 --off 不能同时指定');
  if (!on && !off) throw new Error('需指定 --on 或 --off');
  const isReadonly = on;
  await client.api('PUT', `/knowledge-bases/${kb.id}/readonly`, { isReadonly });
  const asJson = ctxBool(ctx, 'json');
  const payload = { kbId: kb.id, name: kb.name, isReadonly };
  if (asJson) process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
  else printLine(`kbId=${kb.id} readonly=${isReadonly}`);
  return 0;
}

const kbIdFlags = [
  { name: 'kb-name', type: 'string' as const, desc: '知识库名称' },
  { name: 'kb-id', type: 'string' as const, desc: '知识库 id（与 --kb-name 二选一）' },
  { name: 'json', type: 'boolean' as const, desc: '输出完整 JSON' },
];

export const kbCommands: CommandDef[] = [
  {
    id: 'kb.create',
    path: ['kb', 'create'],
    group: 'kb',
    summary: '创建知识库（应用托管目录 %DATA%/<名称>）',
    positionals: [{ name: 'name', required: true, desc: '知识库名称（<=100 字，同时作为目录名）' }],
    flags: [
      { name: 'desc', type: 'string', desc: '描述（<=200 字，空串表示清空）' },
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
    ],
    http: 'POST /api/v1/knowledge-bases',
    examples: ['kb kb create 论文库 --desc "LLM 论文" --json'],
    run: cmdKbCreate,
  },
  {
    id: 'kb.list',
    path: ['kb', 'list'],
    aliases: [['ls']],
    group: 'kb',
    summary: '列出全部知识库',
    http: 'GET /api/v1/knowledge-bases',
    flags: [{ name: 'json', type: 'boolean', desc: '输出完整 JSON' }],
    examples: ['kb kb list', 'kb ls --json'],
    run: cmdKbList,
  },
  {
    id: 'kb.get',
    path: ['kb', 'get'],
    group: 'kb',
    summary: '查看单个知识库详情',
    http: 'GET /api/v1/knowledge-bases/:kbId',
    flags: kbIdFlags,
    examples: ['kb kb get --kb-name 论文库 --json'],
    run: cmdKbGet,
  },
  {
    id: 'kb.update',
    path: ['kb', 'update'],
    group: 'kb',
    summary: '更新知识库名称/描述（至少一项）',
    http: 'PUT /api/v1/knowledge-bases/:kbId',
    flags: [
      ...kbIdFlags,
      { name: 'name', type: 'string', desc: '新名称' },
      { name: 'desc', type: 'string', desc: '新描述（空串=清空）' },
    ],
    examples: ['kb kb update --kb-name 论文库 --name Papers --json'],
    run: cmdKbUpdate,
  },
  {
    id: 'kb.remove',
    path: ['kb', 'remove'],
    group: 'kb',
    summary: '删除知识库（物理目录重命名为 .deleted.<ts>，非硬删）',
    http: 'DELETE /api/v1/knowledge-bases/:kbId',
    flags: [
      ...kbIdFlags,
      { name: 'yes', type: 'boolean', desc: '跳过确认（破坏性操作必须显式）' },
    ],
    examples: ['kb kb remove --kb-name 论文库 --yes'],
    run: cmdKbRemove,
  },
  {
    id: 'kb.readonly',
    path: ['kb', 'readonly'],
    group: 'kb',
    summary: '设置/解除只读库（只读库拒绝 AI/导入等写操作）',
    http: 'PUT /api/v1/knowledge-bases/:kbId/readonly',
    flags: [
      ...kbIdFlags.filter((f) => f.name !== 'json'),
      { name: 'on', type: 'boolean', desc: '设为只读' },
      { name: 'off', type: 'boolean', desc: '解除只读' },
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
    ],
    examples: ['kb kb readonly --kb-name 论文库 --on', 'kb kb readonly --kb-id 3 --off --json'],
    run: cmdKbReadonly,
  },
];
