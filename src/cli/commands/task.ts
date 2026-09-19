// src/cli/commands/task.ts
// 任务：列表/详情/进度/暂停/恢复/取消。
import type { CommandDef } from '../types';
import { emit, printLine, asArray, asRecord, s } from '../output';
import {
  ctxFlag,
  ctxBool,
  ctxNum,
  requireString,
  optionalInt,
  resolveKb,
  queryString,
} from '../helpers';
import { watchProgress } from '../http';
import type { ApiClient } from '../http';

const TASK_TYPES = ['import', 'parse', 'distill_file', 'distill_folder', 'graph', 'index'] as const;
const TASK_STATUSES = [
  'pending',
  'running',
  'paused',
  'completed',
  'failed',
  'cancelled',
] as const;

async function cmdTaskList(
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
    kbId,
    type: ctxFlag(ctx, 'type'),
    status: ctxFlag(ctx, 'status'),
  });
  const res = await client.api('GET', `/tasks${q}`);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const rec = asRecord(d);
    const rows = asArray(rec.items ?? d);
    printLine('taskId\ttype\tstatus\tprogress\tkbId');
    for (const it of rows) {
      const r = asRecord(it);
      printLine(
        `${s(r.id)}\t${s(r.type)}\t${s(r.status)}\t${s(r.progressPct, '0')}\t${s(r.kbId)}`,
      );
    }
  });
  return 0;
}

async function cmdTaskGet(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const taskId = requireString(ctx.positionals[0], 'kb task get <taskId>');
  const res = await client.api('GET', `/tasks/${encodeURIComponent(taskId)}`);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(`taskId=${s(r.id)} type=${s(r.type)} status=${s(r.status)}`);
    printLine(`progressPct=${s(r.progressPct)} kbId=${s(r.kbId)} error=${s(r.errorMessage)}`);
  });
  return 0;
}

async function cmdTaskProgress(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const taskId = requireString(ctx.positionals[0], 'kb task progress <taskId> [--watch]');
  const asJson = ctxBool(ctx, 'json');
  if (ctxBool(ctx, 'watch')) {
    const last = await watchProgress(client, taskId, { watch: true });
    if (asJson && last.payload) {
      process.stdout.write(JSON.stringify(last.payload, null, 2) + '\n');
    }
    return 0;
  }
  const res = await client.api('GET', `/tasks/progress/${encodeURIComponent(taskId)}`);
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(`${s(r.progressPct, '0')}% status=${s(r.status)}`);
  });
  return 0;
}

async function cmdTaskPause(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const taskId = requireString(ctx.positionals[0], 'kb task pause <taskId>');
  const res = await client.api('POST', `/tasks/${encodeURIComponent(taskId)}/pause`);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(`paused taskId=${taskId} checkpoint=${s(r.checkpoint)}`);
  });
  return 0;
}

async function cmdTaskResume(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const taskId = requireString(ctx.positionals[0], 'kb task resume <taskId>');
  const res = await client.api('POST', `/tasks/${encodeURIComponent(taskId)}/resume`);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, () => printLine(`resumed taskId=${taskId}`));
  return 0;
}

async function cmdTaskCancel(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const taskId = requireString(ctx.positionals[0], 'kb task cancel <taskId>');
  const res = await client.api('POST', `/tasks/${encodeURIComponent(taskId)}/cancel`);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, () => printLine(`cancelled taskId=${taskId}`));
  return 0;
}

export const taskCommands: CommandDef[] = [
  {
    id: 'task.list',
    path: ['task', 'list'],
    group: 'task',
    summary: '任务列表',
    http: 'GET /api/v1/tasks',
    flags: [
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
      { name: 'status', type: 'string', enum: [...TASK_STATUSES], desc: '状态筛选' },
      { name: 'type', type: 'string', enum: [...TASK_TYPES], desc: '任务类型筛选' },
      { name: 'kb-name', type: 'string', desc: '按知识库名称筛选' },
      { name: 'kb-id', type: 'string', desc: '按知识库 id 筛选' },
      { name: 'page', type: 'number', default: '1', desc: '页码' },
      { name: 'page-size', type: 'number', default: '20', desc: '每页条数 1-200' },
    ],
    examples: ['kb task list --json', 'kb task list --status running --type distill_file --json'],
    run: cmdTaskList,
  },
  {
    id: 'task.get',
    path: ['task', 'get'],
    group: 'task',
    summary: '任务详情',
    http: 'GET /api/v1/tasks/:taskId',
    positionals: [{ name: 'taskId', required: true, desc: '任务 UUID' }],
    flags: [{ name: 'json', type: 'boolean', desc: '输出完整 JSON' }],
    examples: ['kb task get 550e8400-e29b-41d4-a716-446655440000 --json'],
    run: cmdTaskGet,
  },
  {
    id: 'task.progress',
    path: ['task', 'progress'],
    group: 'task',
    summary: '查询任务进度',
    http: 'GET /api/v1/tasks/progress/:taskId',
    positionals: [{ name: 'taskId', required: true, desc: '任务 UUID' }],
    flags: [
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
      { name: 'watch', type: 'boolean', desc: '每秒轮询直到终态' },
    ],
    examples: ['kb task progress 550e8400-... --watch'],
    run: cmdTaskProgress,
  },
  {
    id: 'task.pause',
    path: ['task', 'pause'],
    group: 'task',
    summary: '暂停任务（写 checkpoint，可续传）',
    http: 'POST /api/v1/tasks/:taskId/pause',
    positionals: [{ name: 'taskId', required: true, desc: '任务 UUID' }],
    flags: [{ name: 'json', type: 'boolean', desc: '输出完整 JSON' }],
    examples: ['kb task pause 550e8400-...'],
    run: cmdTaskPause,
  },
  {
    id: 'task.resume',
    path: ['task', 'resume'],
    group: 'task',
    summary: '恢复已暂停任务',
    http: 'POST /api/v1/tasks/:taskId/resume',
    positionals: [{ name: 'taskId', required: true, desc: '任务 UUID' }],
    flags: [{ name: 'json', type: 'boolean', desc: '输出完整 JSON' }],
    examples: ['kb task resume 550e8400-...'],
    run: cmdTaskResume,
  },
  {
    id: 'task.cancel',
    path: ['task', 'cancel'],
    group: 'task',
    summary: '取消任务',
    http: 'POST /api/v1/tasks/:taskId/cancel',
    positionals: [{ name: 'taskId', required: true, desc: '任务 UUID' }],
    flags: [{ name: 'json', type: 'boolean', desc: '输出完整 JSON' }],
    examples: ['kb task cancel 550e8400-...'],
    run: cmdTaskCancel,
  },
];
