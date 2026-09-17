// src/cli/commands.ts
// 各 CLI 命令实现：全部通过 ApiClient 调用服务端 Controller，零业务逻辑。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  isReadonly?: boolean;
  docCount?: number;
  totalSizeBytes?: number;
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
  // 语义：distill 的入参是 docId（服务端 schema 为 docId: string.min(1)）。
  // 位置参数按「文档相对路径」解释：先在文档列表中按 relPath/filename 精确匹配解析成 docId。
  const res = await client.api('GET', `/knowledge-bases/${kbId}/documents?pageSize=200`);
  const docs = (res.data as { data?: { items?: Array<{ id?: string; relPath?: string; name?: string }> } }).data?.items ?? [];
  const norm = p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const hit =
    docs.find((d) => (d.relPath ?? '') === norm) ??
    docs.find((d) => (d.relPath ?? '').toLowerCase() === norm.toLowerCase()) ??
    docs.find((d) => d.name === norm);
  if (!hit?.id) {
    return fail(new CliError(EXIT.PARAM, `[P] 未找到文档：${p}（可用 kb ls --kb-name "<库名>" 查看文档列表）`));
  }
  const start = await client.api('POST', `/knowledge-bases/${kbId}/distill`, { docId: hit.id });
  const dStart = start.data as { data?: { taskId?: string } };
  const taskId = dStart?.data?.taskId ?? '';
  process.stdout.write(`taskId=${taskId} docId=${hit.id}\n`);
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

export async function cmdTaskCancel(client: ApiClient, ctx: CmdCtx): Promise<number> {
  const taskId = ctx.positionals[0];
  if (!taskId) return fail(new CliError(EXIT.PARAM, '[P] 缺少 taskId'));
  await client.api('POST', `/tasks/${encodeURIComponent(taskId)}/cancel`);
  process.stdout.write('cancelled\n');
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
  const desc = str(ctx.flags['desc']) ?? null;
  const res = await client.api('POST', '/knowledge-bases', { name, description: desc });
  const d = res.data as { data?: { id?: number } };
  process.stdout.write(`kbId=${d?.data?.id ?? ''}\n`);
  return EXIT.SUCCESS;
}

export async function cmdKbList(client: ApiClient, _ctx: CmdCtx): Promise<number> {
  const res = await client.api('GET', '/knowledge-bases');
  const kbs = (res.data as { data?: KbEntry[] }).data ?? [];
  process.stdout.write('kbId\tname\treadonly\tdocs\tsizeBytes\n');
  for (const k of kbs) {
    process.stdout.write(
      `${k.id}\t${k.name ?? ''}\t${k.isReadonly ? 'ro' : 'rw'}\t${k.docCount ?? 0}\t${k.totalSizeBytes ?? 0}\n`,
    );
  }
  return EXIT.SUCCESS;
}

export async function cmdKbRemove(client: ApiClient, ctx: CmdCtx): Promise<number> {
  const name = ctx.positionals.join(' ');
  if (!name) return fail(new CliError(EXIT.PARAM, '[P] 缺少库名：kb kb remove <名称> [--yes]'));
  const kbs = ((await client.api('GET', '/knowledge-bases')).data as { data?: KbEntry[] }).data ?? [];
  const hit = kbs.find((k) => k.name === name);
  if (!hit) return fail(new CliError(EXIT.PARAM, `[P] 未找到知识库：${name}`));
  const yes = ctx.flags['yes'] === true;
  if (!yes) {
    process.stdout.write(`即将删除知识库「${name}」（kbId=${hit.id}）及其托管目录。确认请加 --yes 重新执行。\n`);
    return EXIT.PARAM;
  }
  await client.api('DELETE', `/knowledge-bases/${hit.id}`);
  process.stdout.write(`deleted kbId=${hit.id}\n`);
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

/** kb tree：文件树浏览（仅目录；--files 展示文件）。 */
export async function cmdTree(client: ApiClient, ctx: CmdCtx): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const res = await client.api('GET', `/knowledge-bases/${kbId}/tree`);
  const tree = (res.data as { data?: Array<{ name: string; relPath: string; type: 'dir' | 'file'; fileSize?: number | null }> }).data ?? [];
  const showFiles = ctx.flags['files'] === true;
  const depthLimitFlag = str(ctx.flags['depth']);
  const depthLimit = depthLimitFlag ? Number(depthLimitFlag) : 10;
  if (!Number.isFinite(depthLimit) || depthLimit < 1) {
    return fail(new CliError(EXIT.PARAM, '[P] --depth 需为正整数'));
  }
  let count = 0;
  const walk = (nodes: typeof tree, depth: number): void => {
    for (const n of nodes) {
      if (depth > depthLimit) return;
      if (n.type === 'file' && !showFiles) continue;
      const indent = '  '.repeat(depth);
      const sizeSuffix = n.type === 'file' && n.fileSize != null ? `\t${n.fileSize}B` : '';
      process.stdout.write(`${indent}${n.name}${n.type === 'dir' ? '/' : ''}${sizeSuffix}\n`);
      count += 1;
      if (n.type === 'dir') walk((n as unknown as { children?: typeof tree }).children ?? [], depth + 1);
    }
  };
  walk(tree, 0);
  if (count === 0) process.stdout.write(showFiles ? '（空）\n' : '（无目录，用 --files 查看文件）\n');
  return EXIT.SUCCESS;
}

/** kb open：打开文档所在位置（资源管理器并选中）。仅限本机桌面端数据目录。 */
export async function cmdOpen(client: ApiClient, ctx: CmdCtx): Promise<number> {
  const p = ctx.positionals.join(' ');
  if (!p) return fail(new CliError(EXIT.PARAM, '[P] 缺少路径：kb open "<相对路径>" --kb-name "<库名>"'));
  const kbId = await requireKbId(client, ctx);
  // 1) 定位知识库根目录：与桌面端/服务端语义一致 %DATA%/<库名>
  const kbRes = await client.api('GET', `/knowledge-bases/${kbId}`);
  const kbName = (kbRes.data as { data?: { name?: string } }).data?.name;
  if (!kbName) return fail(new CliError(EXIT.GENERIC, '知识库名缺失'));
  const dataDir = process.env.KB_DATA_DIR ?? path.join(process.env.APPDATA ?? process.env.LOCALAPPDATA ?? os.homedir(), 'KnowledgeBase');
  const root = path.join(dataDir, kbName);
  // 2) relPath → 绝对路径（拒绝越出库目录）
  const norm = p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!norm) return fail(new CliError(EXIT.PARAM, '请提供库内相对路径（如 "notes/笔记.md"）'));
  if (norm.split('/').some((s) => s === '..' || s === '.' || s === '')) {
    return fail(new CliError(EXIT.PARAM, '路径不合法：不允许 . / .. / 空段'));
  }
  const abs = path.join(root, ...norm.split('/'));
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (abs !== root && !abs.startsWith(rootWithSep)) {
    return fail(new CliError(EXIT.PARAM, '路径越出知识库目录'));
  }
  if (!fs.existsSync(abs)) {
    return fail(new CliError(EXIT.PARAM, `路径不存在：${abs}（可先 kb tree --kb-name "<库名>" 查看库内路径）`));
  }
  // 3) 目录 → 资源管理器进入；文件 → 定位并选中
  if (fs.statSync(abs).isDirectory()) {
    await execAsPromised('explorer.exe', [abs]);
    process.stdout.write(`已打开目录：${abs}\n`);
    return EXIT.SUCCESS;
  }
  await execAsPromised('explorer.exe', [`/select,${abs}`]);
  process.stdout.write(`已在资源管理器中定位：${abs}\n`);
  return EXIT.SUCCESS;
}

/** explorer.exe 以非 shell 方式退出码非 0/1 时视为失败（1 = 正常已开窗） */
function execAsPromised(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: 'ignore', windowsHide: true, shell: false });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0 || code === 1) resolve();
      else reject(new Error(`${cmd} 退出码 ${code}`));
    });
  });
}

function fail(err: CliError): Promise<never> {
  return Promise.reject(err);
}
