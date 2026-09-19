// src/cli/commands/draft.ts
// AI 草稿：创建/列表/确认/拒绝/diff。
import type { CommandDef } from '../types';
import { emit, printLine, asArray, asRecord, s } from '../output';
import {
  ctxFlag,
  ctxBool,
  ctxNum,
  requireString,
  requireKbId,
  resolveKb,
  resolveDocIdFromCtx,
  optionalInt,
  queryString,
} from '../helpers';
import type { ApiClient } from '../http';

const DRAFT_STATUS = ['pending', 'confirmed', 'confirmed_sidecar', 'rejected'] as const;

async function cmdDraftCreate(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const targetRaw = requireString(
    ctxFlag(ctx, 'doc') ?? ctxFlag(ctx, 'path') ?? ctx.positionals[0],
    '--doc <docId|相对路径>',
  );
  const targetDocId = await resolveDocIdFromCtx(
    client,
    kbId,
    { ...ctx, positionals: [targetRaw] },
    'kb draft create --doc <docId|路径>',
  );
  const instruction = requireString(
    ctxFlag(ctx, 'instruction') ?? ctx.positionals.slice(1).join(' ').trim(),
    '--instruction <改写指令>',
  );
  const res = await client.api('POST', '/drafts', {
    kbId: String(kbId),
    targetDocId,
    instruction,
  });
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(`draftId=${s(r.id)} status=${s(r.status)} targetDocId=${s(r.targetDocId)}`);
  });
  return 0;
}

async function cmdDraftList(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  let kbId: string | undefined = ctxFlag(ctx, 'kb-id');
  if (!kbId && (ctxFlag(ctx, 'kb-name') || ctxFlag(ctx, 'kb'))) {
    kbId = String((await resolveKb(client, ctx)).id);
  }
  const q = queryString({
    page: optionalInt(ctxNum(ctx, 'page'), 'page', { min: 1 }) ?? 1,
    pageSize:
      optionalInt(ctxNum(ctx, 'page-size'), 'page-size', { min: 1, max: 200, default: 20 }) ?? 20,
    status: ctxFlag(ctx, 'status'),
    kbId,
  });
  const res = await client.api('GET', `/drafts${q}`);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const rec = asRecord(d);
    const rows = asArray(rec.items ?? d);
    printLine('draftId\tstatus\tkbId\ttargetDocId\tcreatedAt');
    for (const it of rows) {
      const r = asRecord(it);
      printLine(
        `${s(r.id)}\t${s(r.status)}\t${s(r.kbId)}\t${s(r.targetDocId)}\t${s(r.createdAt)}`,
      );
    }
  });
  return 0;
}

async function cmdDraftPendingCount(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const res = await client.api('GET', '/drafts/pending-count');
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    printLine(`pending=${s(asRecord(d).count ?? asRecord(d).pending ?? d)}`);
  });
  return 0;
}

async function cmdDraftGet(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const draftId = requireString(
    ctx.positionals[0] ?? ctxFlag(ctx, 'draft-id'),
    'kb draft get <draftId>',
  );
  const res = await client.api('GET', `/drafts/${encodeURIComponent(draftId)}`);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

async function cmdDraftConfirm(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const draftId = requireString(
    ctx.positionals[0] ?? ctxFlag(ctx, 'draft-id'),
    'kb draft confirm <draftId>',
  );
  const res = await client.api('POST', `/drafts/${encodeURIComponent(draftId)}/confirm`, {});
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(`confirmed draftId=${draftId} status=${s(r.status)}`);
  });
  return 0;
}

async function cmdDraftReject(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const draftId = requireString(
    ctx.positionals[0] ?? ctxFlag(ctx, 'draft-id'),
    'kb draft reject <draftId>',
  );
  const res = await client.api('POST', `/drafts/${encodeURIComponent(draftId)}/reject`, {});
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, () => printLine(`rejected draftId=${draftId}`));
  return 0;
}

async function cmdDraftDiff(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const draftId = requireString(
    ctx.positionals[0] ?? ctxFlag(ctx, 'draft-id'),
    'kb draft diff <draftId>',
  );
  const res = await client.api('GET', `/drafts/${encodeURIComponent(draftId)}/diff`);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    const hunks = asArray(r.hunks ?? d);
    if (hunks.length === 0) {
      printLine(JSON.stringify(r, null, 2));
      return;
    }
    printLine(`hunks=${hunks.length}`);
    hunks.forEach((h, i) => {
      const hr = asRecord(h);
      printLine(`--- hunk[${i}] ${s(hr.header ?? hr.title)}`);
      printLine(s(hr.text ?? hr.diff ?? JSON.stringify(hr)));
    });
  });
  return 0;
}

async function cmdDraftInline(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const draftId = requireString(
    ctx.positionals[0] ?? ctxFlag(ctx, 'draft-id'),
    'kb draft inline <draftId> --hunk <index>',
  );
  const hunkIndex = requireString(
    ctxFlag(ctx, 'hunk') ?? ctx.positionals[1],
    '--hunk <index>',
  );
  const idx = Number(hunkIndex);
  if (!Number.isInteger(idx) || idx < 0) throw new Error('--hunk 需为非负整数');
  const res = await client.api(
    'GET',
    `/drafts/${encodeURIComponent(draftId)}/diff/${idx}/inline`,
  );
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

export const draftCommands: CommandDef[] = [
  {
    id: 'draft.create',
    path: ['draft', 'create'],
    group: 'draft',
    summary: '对目标文档发起 AI 改写草稿',
    http: 'POST /api/v1/drafts',
    flags: [
      { name: 'kb-name', type: 'string', required: true, desc: '知识库名称' },
      { name: 'kb-id', type: 'string', desc: '知识库 id' },
      { name: 'doc', type: 'string', desc: '目标文档 docId 或相对路径' },
      { name: 'path', type: 'string', desc: '同 --doc' },
      { name: 'instruction', type: 'string', required: true, desc: '改写指令（<=4000 字）' },
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
    ],
    examples: [
      'kb draft create --kb-name 论文库 --doc papers/a.md --instruction "压缩为三段摘要" --json',
    ],
    run: cmdDraftCreate,
  },
  {
    id: 'draft.list',
    path: ['draft', 'list'],
    group: 'draft',
    summary: '草稿列表',
    http: 'GET /api/v1/drafts',
    flags: [
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
      { name: 'status', type: 'string', enum: [...DRAFT_STATUS], desc: '草稿状态' },
      { name: 'kb-name', type: 'string', desc: '按知识库筛选' },
      { name: 'kb-id', type: 'string', desc: '按知识库 id 筛选' },
      { name: 'page', type: 'number', default: '1', desc: '页码' },
      { name: 'page-size', type: 'number', default: '20', desc: '每页条数' },
    ],
    examples: ['kb draft list --status pending --json'],
    run: cmdDraftList,
  },
  {
    id: 'draft.pending-count',
    path: ['draft', 'pending-count'],
    group: 'draft',
    summary: '待确认草稿数量',
    http: 'GET /api/v1/drafts/pending-count',
    flags: [{ name: 'json', type: 'boolean', desc: '输出完整 JSON' }],
    examples: ['kb draft pending-count --json'],
    run: cmdDraftPendingCount,
  },
  {
    id: 'draft.get',
    path: ['draft', 'get'],
    group: 'draft',
    summary: '草稿详情',
    http: 'GET /api/v1/drafts/:draftId',
    positionals: [{ name: 'draftId', required: true, desc: '草稿 id' }],
    flags: [{ name: 'json', type: 'boolean', desc: '输出完整 JSON' }],
    examples: ['kb draft get DRAFT_ID --json'],
    run: cmdDraftGet,
  },
  {
    id: 'draft.confirm',
    path: ['draft', 'confirm'],
    group: 'draft',
    summary: '确认草稿（写回文档或 sidecar）',
    http: 'POST /api/v1/drafts/:draftId/confirm',
    positionals: [{ name: 'draftId', required: true, desc: '草稿 id' }],
    flags: [{ name: 'json', type: 'boolean', desc: '输出完整 JSON' }],
    examples: ['kb draft confirm DRAFT_ID --json'],
    run: cmdDraftConfirm,
  },
  {
    id: 'draft.reject',
    path: ['draft', 'reject'],
    group: 'draft',
    summary: '拒绝草稿',
    http: 'POST /api/v1/drafts/:draftId/reject',
    positionals: [{ name: 'draftId', required: true, desc: '草稿 id' }],
    flags: [{ name: 'json', type: 'boolean', desc: '输出完整 JSON' }],
    examples: ['kb draft reject DRAFT_ID'],
    run: cmdDraftReject,
  },
  {
    id: 'draft.diff',
    path: ['draft', 'diff'],
    group: 'draft',
    summary: '草稿与原文 diff',
    http: 'GET /api/v1/drafts/:draftId/diff',
    positionals: [{ name: 'draftId', required: true, desc: '草稿 id' }],
    flags: [{ name: 'json', type: 'boolean', desc: '输出完整 JSON' }],
    examples: ['kb draft diff DRAFT_ID --json'],
    run: cmdDraftDiff,
  },
  {
    id: 'draft.inline',
    path: ['draft', 'inline'],
    group: 'draft',
    summary: '指定 hunk 的 inline diff',
    http: 'GET /api/v1/drafts/:draftId/diff/:hunkIndex/inline',
    positionals: [{ name: 'draftId', required: true, desc: '草稿 id' }],
    flags: [
      { name: 'hunk', type: 'string', required: true, desc: 'hunk 下标（从 0 起）' },
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
    ],
    examples: ['kb draft inline DRAFT_ID --hunk 0 --json'],
    run: cmdDraftInline,
  },
];
