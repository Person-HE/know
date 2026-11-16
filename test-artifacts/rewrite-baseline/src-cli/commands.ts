// src/cli/commands.ts
// 各 CLI 命令实现：全部通过 ApiClient 调用服务端 Controller，零业务逻辑。
import { ApiClient, watchProgress } from './http';
import { EXIT, CliError } from './index';

export interface CmdCtx {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

interface KbEntry {
  id: number;
  name?: string;
  readonly?: boolean;
}

/** 解析 --kb-name → kbId；缺失或找不到时抛 PARAM 错误。 */
function requireKbId(client: ApiClient, ctx: CmdCtx): Promise<number> {
  const name = typeof ctx.flags['kb-name'] === 'string' ? ctx.flags['kb-name'] : undefined;
  if (!name) {
    return Promise.reject(new CliError(EXIT.PARAM, '[P] 缺少 --kb-name 参数'));
  }
  return client.api('GET', '/knowledge-bases').then((res) => {
    const kbs = (res.data as { data?: KbEntry[] }).data ?? [];
    const hit = kbs.find((k) => k.name === name);
    if (!hit) return Promise.reject(new CliError(EXIT.PARAM, `[P] 未找到知识库：${name}`));
    return hit.id;
  });
}

function str(v: string | boolean | undefined): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

export async function cmdQuery(client: ApiClient, ctx: CmdCtx): Promise<number> {
  const question = ctx.positionals.join(' ');
  if (!question) return fail(new CliError(EXIT.PARAM, '[P] 缺少问题：kb query "<问题>"'));
  const kbId = await requireKbId(client, ctx);
  const asJson = ctx.flags['json'] === true;
  const res = await client.api('POST', `/knowledge-bases/${kbId}/ask`, { query: question, topK: 5 });
  const d = res.data as { data?: { answer?: string; citations?: unknown[]; refs?: unknown[] } };
  const answer = d?.data?.answer ?? '';
  if (asJson) {
    process.stdout.write(JSON.stringify(d?.data ?? {}, null, 2) + '\n');
  } else {
    process.stdout.write(answer + '\n');
    const refs = d?.data?.citations ?? d?.data?.refs ?? [];
    if (Array.isArray(refs) && refs.length) {
      process.stdout.write('\n引用：\n');
      refs.forEach((r, i) => process.stdout.write(`  [${i + 1}] ${JSON.stringify(r)}\n`));
    }
  }
  return EXIT.SUCCESS;
}

export async function cmdAdd(client: ApiClient, ctx: CmdCtx): Promise<number> {
  const p = ctx.positionals.join(' ');
  if (!p) return fail(new CliError(EXIT.PARAM, '[P] 缺少路径：kb add "<路径>"'));
  const kbId = await requireKbId(client, ctx);
  const res = await client.api('POST', `/knowledge-bases/${kbId}/imports`, { target: p, recursive: true });
  const d = res.data as { data?: { taskId?: string } };
  const taskId = d?.data?.taskId ?? '';
  process.stdout.write(`taskId=${taskId} status=started\n`);
  return EXIT.SUCCESS;
}

export async function cmdDistill(client: ApiClient, ctx: CmdCtx): Promise<number> {
  const p = ctx.positionals.join(' ');
  if (!p) return fail(new CliError(EXIT.PARAM, '[P] 缺少路径：kb distill "<路径>"'));
  const kbId = await requireKbId(client, ctx);
  const res = await client.api('POST', `/knowledge-bases/${kbId}/distill`, { docId: p });
  const d = res.data as { data?: { taskId?: string } };
  const taskId = d?.data?.taskId ?? '';
  process.stdout.write(`taskId=${taskId}\n`);
  return EXIT.SUCCESS;
}

export async function cmdGraphGenerate(client: ApiClient, ctx: CmdCtx): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const res = await client.api('POST', `/knowledge-bases/${kbId}/graph`, { fullRebuild: false });
  const d = res.data as { data?: { taskId?: string } };
  const taskId = d?.data?.taskId ?? '';
  process.stdout.write(`taskId=${taskId}\n`);
  return EXIT.SUCCESS;
}

export async function cmdGraphExport(client: ApiClient, ctx: CmdCtx): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const format = str(ctx.flags['format']) ?? 'json';
  if (format !== 'json' && format !== 'dot') {
    return fail(new CliError(EXIT.PARAM, '[P] --format 仅支持 json|dot'));
  }
  const res = await client.api('GET', `/knowledge-bases/${kbId}/graph/export?format=${format}`);
  const d = res.data as { data?: unknown };
  if (format === 'dot') {
    // dot 输出可能是纯文本
    const out = d?.data ?? '';
    process.stdout.write(typeof out === 'string' ? out + '\n' : JSON.stringify(out, null, 2) + '\n');
  } else {
    process.stdout.write(JSON.stringify(d?.data ?? {}, null, 2) + '\n');
  }
  return EXIT.SUCCESS;
}

export async function cmdTaskList(client: ApiClient, ctx: CmdCtx): Promise<number> {
  const status = str(ctx.flags['status']);
  const q = status ? `?status=${encodeURIComponent(status)}` : '';
  const res = await client.api('GET', `/tasks${q}`);
  const d = res.data as { data?: { items?: Array<{ id?: string; type?: string; status?: string; progressPct?: number }> } };
  const rows = d?.data?.items ?? [];
  process.stdout.write('taskId\ttype\tstatus\tprogress\n');
  for (const r of rows) {
    process.stdout.write(`${r.id ?? ''}\t${r.type ?? ''}\t${r.status ?? ''}\t${r.progressPct ?? 0}\n`);
  }
  return EXIT.SUCCESS;
}

export async function cmdTaskProgress(client: ApiClient, ctx: CmdCtx): Promise<number> {
  const taskId = ctx.positionals[0];
  if (!taskId) return fail(new CliError(EXIT.PARAM, '[P] 缺少 taskId：kb task progress <taskId>'));
  const watch = ctx.flags['watch'] === true;
  if (watch) {
    await watchProgress(client, taskId, { watch: true });
    return EXIT.SUCCESS;
  }
  const res = await client.api('GET', `/tasks/progress/${encodeURIComponent(taskId)}`);
  const d = res.data as { data?: { progressPct?: number; status?: string } };
  const text = `${d?.data?.progressPct ?? 0}%`;
  process.stdout.write(text + '\n');
  return EXIT.SUCCESS;
}

export async function cmdTaskPause(client: ApiClient, ctx: CmdCtx): Promise<number> {
  const taskId = ctx.positionals[0];
  if (!taskId) return fail(new CliError(EXIT.PARAM, '[P] 缺少 taskId'));
  const res = await client.api('POST', `/tasks/${encodeURIComponent(taskId)}/pause`);
  const d = res.data as { data?: { checkpoint?: string } };
  process.stdout.write(`paused checkpoint=${d?.data?.checkpoint ?? ''}\n`);
  return EXIT.SUCCESS;
}

export async function cmdTaskResume(client: ApiClient, ctx: CmdCtx): Promise<number> {
  const taskId = ctx.positionals[0];
  if (!taskId) return fail(new CliError(EXIT.PARAM, '[P] 缺少 taskId'));
  await client.api('POST', `/tasks/${encodeURIComponent(taskId)}/resume`);
  process.stdout.write('resumed\n');
  return EXIT.SUCCESS;
}

export async function cmdLs(client: ApiClient, ctx: CmdCtx): Promise<number> {
  const name = str(ctx.flags['kb-name']);
  if (!name) {
    const res = await client.api('GET', '/knowledge-bases');
    const kbs = (res.data as { data?: KbEntry[] }).data ?? [];
    process.stdout.write('kbId\tname\n');
    for (const k of kbs) process.stdout.write(`${k.id}\t${k.name ?? ''}\n`);
    return EXIT.SUCCESS;
  }
  const kbId = await requireKbId(client, ctx);
  const res = await client.api('GET', `/knowledge-bases/${kbId}/documents?pageSize=200`);
  const docs = (res.data as { data?: { items?: Array<{ id?: string; name?: string; parseStatus?: string }> } }).data?.items ?? [];
  process.stdout.write('docId\tfilename\tstatus\n');
  for (const d of docs) process.stdout.write(`${d.id ?? ''}\t${d.name ?? ''}\t${d.parseStatus ?? ''}\n`);
  return EXIT.SUCCESS;
}

export async function cmdKbCreate(client: ApiClient, ctx: CmdCtx): Promise<number> {
  const name = ctx.positionals.join(' ');
  if (!name) return fail(new CliError(EXIT.PARAM, '[P] 缺少库名：kb kb create <名称>'));
  const res = await client.api('POST', '/knowledge-bases', { name, description: null });
  const d = res.data as { data?: { id?: number } };
  process.stdout.write(`kbId=${d?.data?.id ?? ''}\n`);
  return EXIT.SUCCESS;
}

export async function cmdKbReadonly(client: ApiClient, ctx: CmdCtx): Promise<number> {
  const name = ctx.positionals.join(' ');
  if (!name) return fail(new CliError(EXIT.PARAM, '[P] 缺少库名：kb kb readonly <库名> --on|--off'));
  const on = ctx.flags['on'] === true;
  const off = ctx.flags['off'] === true;
  if (!on && !off) return fail(new CliError(EXIT.PARAM, '[P] 需指定 --on 或 --off'));
  const readonly = on ? true : false;
  const kbs = ((await client.api('GET', '/knowledge-bases')).data as { data?: KbEntry[] }).data ?? [];
  const hit = kbs.find((k) => k.name === name);
  if (!hit) return fail(new CliError(EXIT.PARAM, `[P] 未找到知识库：${name}`));
  await client.api('PUT', `/knowledge-bases/${hit.id}/readonly`, { isReadonly: readonly });
  process.stdout.write(`readonly=${readonly}\n`);
  return EXIT.SUCCESS;
}

function fail(err: CliError): Promise<never> {
  return Promise.reject(err);
}
