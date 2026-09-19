// src/cli/commands/document.ts
// 文档：列表/树/扫描/新建/详情/删除/预览/读写原文/导入/蒸馏/重索引/打开位置。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

import type { CommandDef } from '../types';
import { emit, printLine, asArray, asRecord, s } from '../output';
import {
  ctxFlag,
  ctxBool,
  ctxNum,
  requireKbId,
  requirePathArg,
  resolveDocIdFromCtx,
  normalizeRelPath,
  resolveKb,
  queryString,
  requireYes,
  optionalInt,
} from '../helpers';
import { listFlag } from '../args';
import { dataDir } from '../http';
import type { ApiClient } from '../http';
import { EXIT } from '../exit';

const DOC_STATUS = ['pending', 'parsing', 'indexed', 'failed'] as const;
const SORT_KEYS = ['filename', 'changed', 'created'] as const;

function textDocList(d: unknown): void {
  const rec = asRecord(d);
  const rows = Array.isArray(d) ? d : asArray(rec.items ?? rec);
  const total = rec.total ?? rec.totalCount;
  printLine('docId\trelPath\tname\tstatus\text\tsizeBytes');
  for (const it of rows) {
    const r = asRecord(it);
    printLine(
      `${s(r.id)}\t${s(r.relPath)}\t${s(r.name)}\t${s(r.parseStatus ?? r.status)}\t${s(r.ext)}\t${s(r.sizeBytes)}`,
    );
  }
  if (total !== undefined) {
    printLine(`# total=${s(total)} page=${s(rec.page)} pageSize=${s(rec.pageSize)}`);
  }
}

function walkTree(nodes: unknown[], depth: number, depthLimit: number, showFiles: boolean): number {
  let count = 0;
  for (const n of nodes) {
    const r = asRecord(n);
    const type = s(r.type) === 'dir' ? 'dir' : 'file';
    if (depth > depthLimit) return count;
    if (type === 'file' && !showFiles) continue;
    const indent = '  '.repeat(depth);
    const sizeSuffix = type === 'file' && r.fileSize != null ? `\t${s(r.fileSize)}B` : '';
    printLine(`${indent}${s(r.name)}${type === 'dir' ? '/' : ''}${sizeSuffix}`);
    count += 1;
    if (type === 'dir') {
      const children = Array.isArray(r.children) ? (r.children as unknown[]) : [];
      count += walkTree(children, depth + 1, depthLimit, showFiles);
    }
  }
  return count;
}

async function resolveDocIdArg(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
  usage: string,
): Promise<string> {
  const raw = requirePathArg(ctx, usage);
  const hasKb = Boolean(ctxFlag(ctx, 'kb-name') || ctxFlag(ctx, 'kb-id'));
  if (!hasKb && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
    return raw;
  }
  const kbId = await requireKbId(client, ctx);
  return resolveDocIdFromCtx(client, kbId, ctx, usage);
}

async function cmdDocList(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const q = queryString({
    page: optionalInt(ctxNum(ctx, 'page'), 'page', { min: 1 }) ?? 1,
    pageSize:
      optionalInt(ctxNum(ctx, 'page-size'), 'page-size', { min: 1, max: 200, default: 20 }),
    sort: ctxFlag(ctx, 'sort'),
    dir: ctxFlag(ctx, 'dir'),
    ext: listFlag(ctx.parsed, 'ext').join(',') || undefined,
    title: ctxFlag(ctx, 'title'),
    status: listFlag(ctx.parsed, 'status').join(',') || undefined,
    changedFrom: ctxFlag(ctx, 'changed-from'),
    changedUntil: ctxFlag(ctx, 'changed-until'),
    createdFrom: ctxFlag(ctx, 'created-from'),
    createdUntil: ctxFlag(ctx, 'created-until'),
    tag: ctxFlag(ctx, 'tag'),
    resolved: ctxBool(ctx, 'resolved') ? 'true' : undefined,
  });
  const res = await client.api('GET', `/knowledge-bases/${kbId}/documents${q}`);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, textDocList);
  return 0;
}

async function cmdDocTree(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const res = await client.api('GET', `/knowledge-bases/${kbId}/tree`);
  const asJson = ctxBool(ctx, 'json');
  if (asJson) {
    emit(res.data, true);
    return 0;
  }
  const tree = asArray(asRecord(res.data).data);
  const showFiles = ctxBool(ctx, 'files');
  const depthLimit =
    optionalInt(ctxNum(ctx, 'depth'), 'depth', { min: 1, default: 10 }) ?? 10;
  const count = walkTree(tree, 0, depthLimit, showFiles);
  if (count === 0) printLine(showFiles ? '（空）' : '（无目录，用 --files 查看文件）');
  return 0;
}

async function cmdDocScan(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const dir = ctxFlag(ctx, 'dir') ?? '/';
  const res = await client.api('POST', `/knowledge-bases/${kbId}/scan`, { dir });
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(
      `scanned=${s(r.scanned)} added=${s(r.added)} changed=${s(r.changed)} unchanged=${s(r.unchanged)} removed=${s(r.removed)}`,
    );
  });
  return 0;
}

async function cmdDocCreate(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const dir = ctxFlag(ctx, 'dir') ?? '/';
  const name = ctxFlag(ctx, 'name');
  const body: Record<string, unknown> = { dir };
  if (name !== undefined) body.name = name;
  const res = await client.api('POST', `/knowledge-bases/${kbId}/documents`, body);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(`docId=${s(r.id)} relPath=${s(r.relPath)} name=${s(r.name)}`);
  });
  return 0;
}

async function cmdDocGet(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const id = await resolveDocIdArg(
    client,
    ctx,
    'kb doc get <docId|相对路径> --kb-name <库名>',
  );
  const res = await client.api('GET', `/documents/${encodeURIComponent(id)}`);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(
      `docId=${s(r.id)} relPath=${s(r.relPath)} name=${s(r.name)} status=${s(r.parseStatus)}`,
    );
    printLine(`ext=${s(r.ext)} sizeBytes=${s(r.sizeBytes)} title=${s(r.title)}`);
  });
  return 0;
}

async function cmdDocDelete(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const id = await resolveDocIdArg(
    client,
    ctx,
    'kb doc delete <docId|相对路径> --kb-name <库名> --yes',
  );
  requireYes(ctx, `即将删除文档 ${id}。确认请加 --yes 重新执行。`);
  await client.api('DELETE', `/documents/${encodeURIComponent(id)}`);
  const asJson = ctxBool(ctx, 'json');
  if (asJson) {
    process.stdout.write(JSON.stringify({ deleted: true, docId: id }, null, 2) + '\n');
  } else {
    printLine(`deleted docId=${id}`);
  }
  return 0;
}

async function cmdDocPreview(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const id = await resolveDocIdArg(
    client,
    ctx,
    'kb doc preview <docId|相对路径> --kb-name <库名>',
  );
  const res = await client.api('GET', `/documents/${encodeURIComponent(id)}/preview`);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    printLine(JSON.stringify(asRecord(d), null, 2));
  });
  return 0;
}

async function cmdDocRead(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const id = await resolveDocIdArg(
    client,
    ctx,
    'kb doc read <docId|相对路径> --kb-name <库名>',
  );
  const res = await client.api('GET', `/documents/${encodeURIComponent(id)}/content`);
  const asJson = ctxBool(ctx, 'json');
  if (asJson) {
    emit(res.data, true);
  } else {
    const d = asRecord(asRecord(res.data).data);
    const content = s(d.content ?? d.text ?? asRecord(res.data).data);
    process.stdout.write(content.endsWith('\n') ? content : `${content}\n`);
  }
  return 0;
}

async function cmdDocWrite(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const id = await resolveDocIdArg(
    client,
    ctx,
    'kb doc write <docId|相对路径> --file <本地文件> | --content <文本>',
  );

  const file = ctxFlag(ctx, 'file');
  const contentFlag = ctxFlag(ctx, 'content');
  let content: string;
  if (file !== undefined && contentFlag !== undefined) {
    throw new Error('--file 与 --content 不能同时使用');
  } else if (file !== undefined) {
    const abs = path.resolve(file);
    if (!fs.existsSync(abs)) throw new Error(`文件不存在：${abs}`);
    content = fs.readFileSync(abs, 'utf8');
  } else if (contentFlag !== undefined) {
    content = contentFlag;
  } else if (!process.stdin.isTTY) {
    content = fs.readFileSync(0, 'utf8');
  } else {
    throw new Error('缺少内容：--file <路径> 或 --content <文本>');
  }

  const body: Record<string, unknown> = { content };
  const sha = ctxFlag(ctx, 'expected-sha256');
  if (sha !== undefined) body.expectedSha256 = sha;

  const res = await client.api('PUT', `/documents/${encodeURIComponent(id)}/content`, body);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(`docId=${s(r.docId ?? id)} sha256=${s(r.sha256)} bytes=${s(r.sizeBytes)}`);
  });
  return 0;
}

async function cmdDocImport(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const target = ctx.positionals.join(' ').trim() || ctxFlag(ctx, 'target') || '/';
  const recursive = !ctxBool(ctx, 'no-recursive');
  const res = await client.api('POST', `/knowledge-bases/${kbId}/imports`, {
    target,
    recursive,
  });
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(`taskId=${s(r.taskId)} target=${s(target)} recursive=${recursive}`);
  });
  return 0;
}

async function cmdDocDistill(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const docId = await resolveDocIdFromCtx(
    client,
    kbId,
    ctx,
    'kb doc distill --kb-name <库名> --path <相对路径|docId>',
  );
  const mode = ctxFlag(ctx, 'mode') ?? 'summary';
  if (mode !== 'summary' && mode !== 'curator') {
    throw new Error('--mode 仅支持 summary | curator');
  }
  const maxChars = optionalInt(ctxNum(ctx, 'max-chars'), 'max-chars', {
    min: 100,
    max: 500000,
    default: 12000,
  });
  const body: Record<string, unknown> = { docId, mode };
  if (maxChars !== undefined) body.maxChars = maxChars;
  const res = await client.api('POST', `/knowledge-bases/${kbId}/distill`, body);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(`taskId=${s(r.taskId)} docId=${docId} mode=${mode}`);
  });
  return 0;
}

async function cmdDocReindex(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const force = ctxBool(ctx, 'force');
  const res = await client.api('POST', `/knowledge-bases/${kbId}/reindex`, {
    forceReindex: force,
  });
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(
      `kbId=${s(r.kbId)} total=${s(r.total)} reindexed=${s(r.reindexed)} skipped=${s(r.skipped)} failed=${s(r.failed)}`,
    );
  });
  return 0;
}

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

async function cmdDocOpen(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const p = requirePathArg(ctx, 'kb doc open --kb-name <库名> --path <相对路径>');
  const kb = await resolveKb(client, ctx);
  const root = path.join(dataDir(), kb.name ?? '');
  const norm = normalizeRelPath(p);
  if (!norm) throw new Error('请提供库内相对路径（如 notes/笔记.md）');
  if (norm.split('/').some((seg) => seg === '..' || seg === '.' || seg === '')) {
    throw new Error('路径不合法：不允许 . / .. / 空段');
  }
  const abs = path.join(root, ...norm.split('/'));
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (abs !== root && !abs.startsWith(rootWithSep)) {
    throw new Error('路径越出知识库目录');
  }
  if (!fs.existsSync(abs)) {
    throw new Error(`路径不存在：${abs}（可先 kb doc tree --kb-name 查看）`);
  }
  if (fs.statSync(abs).isDirectory()) {
    await execAsPromised('explorer.exe', [abs]);
    printLine(`已打开目录：${abs}`);
  } else {
    await execAsPromised('explorer.exe', [`/select,${abs}`]);
    printLine(`已在资源管理器中定位：${abs}`);
  }
  return EXIT.SUCCESS;
}

const kbFlags = [
  { name: 'kb-name', type: 'string' as const, desc: '知识库名称' },
  { name: 'kb-id', type: 'string' as const, desc: '知识库 id' },
  { name: 'json', type: 'boolean' as const, desc: '输出完整 JSON' },
];

export const documentCommands: CommandDef[] = [
  {
    id: 'doc.list',
    path: ['doc', 'list'],
    aliases: [['ls', 'docs']],
    group: 'doc',
    summary: '列出知识库内文档（支持多维筛选/分页/排序）',
    description:
      'ext/status 可用逗号分隔多值。resolved=true 时 join 元数据返回 title/summary/keywords/tags。',
    http: 'GET /api/v1/knowledge-bases/:kbId/documents',
    flags: [
      ...kbFlags,
      { name: 'page', type: 'number', default: '1', desc: '页码，>=1' },
      { name: 'page-size', type: 'number', default: '20', desc: '每页条数 1-200' },
      { name: 'sort', type: 'string', enum: [...SORT_KEYS], default: 'filename', desc: '排序字段' },
      { name: 'dir', type: 'string', desc: '目录前缀筛选' },
      { name: 'ext', type: 'string[]', desc: '扩展名（无点，小写），可重复或逗号分隔' },
      { name: 'title', type: 'string', desc: '标题/文件名模糊匹配' },
      { name: 'status', type: 'string[]', enum: [...DOC_STATUS], desc: '解析状态筛选' },
      { name: 'changed-from', type: 'string', desc: '变更起始日 YYYY-MM-DD' },
      { name: 'changed-until', type: 'string', desc: '变更截止日 YYYY-MM-DD' },
      { name: 'created-from', type: 'string', desc: '创建起始日 YYYY-MM-DD' },
      { name: 'created-until', type: 'string', desc: '创建截止日 YYYY-MM-DD' },
      { name: 'tag', type: 'string', desc: '标签筛选' },
      { name: 'resolved', type: 'boolean', desc: '返回 title/summary/keywords/tags' },
    ],
    examples: [
      'kb doc list --kb-name 论文库 --json',
      'kb doc list --kb-name 论文库 --ext md,pdf --status indexed --resolved --json',
      'kb doc list --kb-name 论文库 --title transformer --page-size 50',
    ],
    run: cmdDocList,
  },
  {
    id: 'doc.tree',
    path: ['doc', 'tree'],
    aliases: [['tree']],
    group: 'doc',
    summary: '树形展示知识库目录结构',
    http: 'GET /api/v1/knowledge-bases/:kbId/tree',
    flags: [
      ...kbFlags,
      { name: 'files', type: 'boolean', desc: '同时展示文件' },
      { name: 'depth', type: 'number', default: '10', desc: '最大深度 >=1' },
    ],
    examples: ['kb doc tree --kb-name 论文库', 'kb tree --kb-name 论文库 --files --depth 3'],
    run: cmdDocTree,
  },
  {
    id: 'doc.scan',
    path: ['doc', 'scan'],
    group: 'doc',
    summary: '扫描库内目录，登记变更并触发解析任务',
    http: 'POST /api/v1/knowledge-bases/:kbId/scan',
    flags: [
      ...kbFlags,
      { name: 'dir', type: 'string', default: '/', desc: '库内目录，默认整库' },
    ],
    examples: ['kb doc scan --kb-name 论文库 --dir /notes --json'],
    run: cmdDocScan,
  },
  {
    id: 'doc.create',
    path: ['doc', 'create'],
    group: 'doc',
    summary: '新建 Markdown 文档（同名自动去重，无 .md 会补全）',
    http: 'POST /api/v1/knowledge-bases/:kbId/documents',
    flags: [
      ...kbFlags,
      { name: 'dir', type: 'string', default: '/', desc: '目标目录（相对库根）' },
      { name: 'name', type: 'string', default: '未命名.md', desc: '文件名' },
    ],
    examples: ['kb doc create --kb-name 论文库 --dir /notes --name 读书笔记 --json'],
    run: cmdDocCreate,
  },
  {
    id: 'doc.get',
    path: ['doc', 'get'],
    group: 'doc',
    summary: '文档详情',
    http: 'GET /api/v1/documents/:docId',
    positionals: [
      { name: 'docId|relPath', required: true, desc: '文档 id，或配合 --kb-name 的相对路径' },
    ],
    flags: kbFlags,
    examples: ['kb doc get 550e8400-e29b-41d4-a716-446655440000 --json'],
    run: cmdDocGet,
  },
  {
    id: 'doc.delete',
    path: ['doc', 'delete'],
    group: 'doc',
    summary: '删除文档',
    http: 'DELETE /api/v1/documents/:docId',
    positionals: [{ name: 'docId|relPath', required: true, desc: '文档 id 或相对路径' }],
    flags: [
      ...kbFlags,
      { name: 'yes', type: 'boolean', desc: '跳过确认' },
    ],
    examples: ['kb doc delete --kb-name 论文库 --path notes/a.md --yes'],
    run: cmdDocDelete,
  },
  {
    id: 'doc.preview',
    path: ['doc', 'preview'],
    group: 'doc',
    summary: '文档预览（文本/元信息/媒体信息）',
    http: 'GET /api/v1/documents/:docId/preview',
    positionals: [{ name: 'docId|relPath', required: true, desc: '文档 id 或相对路径' }],
    flags: kbFlags,
    examples: ['kb doc preview --kb-name 论文库 --path notes/a.md --json'],
    run: cmdDocPreview,
  },
  {
    id: 'doc.read',
    path: ['doc', 'read'],
    group: 'doc',
    summary: '读取可编辑文档原文',
    http: 'GET /api/v1/documents/:docId/content',
    positionals: [{ name: 'docId|relPath', required: true, desc: '文档 id 或相对路径' }],
    flags: kbFlags,
    examples: ['kb doc read --kb-name 论文库 --path notes/a.md'],
    run: cmdDocRead,
  },
  {
    id: 'doc.write',
    path: ['doc', 'write'],
    group: 'doc',
    summary: '写回文档原文（全量覆盖，可选乐观锁）',
    description:
      '仅白名单纯文本扩展名可写（md/txt/json/yaml 等）。--expected-sha256 不一致时服务端拒绝（KBB010）。',
    http: 'PUT /api/v1/documents/:docId/content',
    positionals: [{ name: 'docId|relPath', required: true, desc: '文档 id 或相对路径' }],
    flags: [
      ...kbFlags,
      { name: 'file', type: 'string', desc: '本地文件路径（内容作为新正文）' },
      { name: 'content', type: 'string', desc: '直接写入的文本' },
      { name: 'expected-sha256', type: 'string', desc: '编辑前文件 SHA-256（64 位 hex）' },
    ],
    examples: [
      'kb doc write --kb-name 论文库 --path notes/a.md --file ./draft.md',
      'kb doc write --kb-name 论文库 --path notes/a.md --content "# Hello"',
    ],
    run: cmdDocWrite,
  },
  {
    id: 'doc.import',
    path: ['doc', 'import'],
    aliases: [['add']],
    group: 'doc',
    summary: '按库内路径发起导入任务',
    description:
      'target 为库内相对概念路径；空或 / 表示整库。返回 taskId，可用 kb task progress --watch 跟踪。',
    http: 'POST /api/v1/knowledge-bases/:kbId/imports',
    positionals: [{ name: 'target', desc: '库内路径，默认 /' }],
    flags: [
      ...kbFlags,
      { name: 'target', type: 'string', desc: '库内路径（与位置参数等价）' },
      { name: 'no-recursive', type: 'boolean', desc: '仅导入该层，不递归' },
    ],
    examples: ['kb doc import --kb-name 论文库 /', 'kb add "/papers" --kb-name 论文库 --json'],
    run: cmdDocImport,
  },
  {
    id: 'doc.distill',
    path: ['doc', 'distill'],
    aliases: [['distill']],
    group: 'doc',
    summary: '对文档发起 AI 蒸馏（摘要/策展）',
    description: 'mode=summary 普通摘要；mode=curator 策展式摘要。路径会先解析为 docId。',
    http: 'POST /api/v1/knowledge-bases/:kbId/distill',
    positionals: [{ name: 'relPath|docId', desc: '文档路径或 id（也可用 --path）' }],
    flags: [
      ...kbFlags,
      { name: 'path', type: 'string', desc: '文档相对路径或 docId' },
      {
        name: 'mode',
        type: 'string',
        enum: ['summary', 'curator'],
        default: 'summary',
        desc: '蒸馏模式',
      },
      {
        name: 'max-chars',
        type: 'number',
        default: '12000',
        desc: '参与蒸馏的最大字符数 100-500000',
      },
    ],
    examples: [
      'kb doc distill --kb-name 论文库 --path papers/llm.md --mode curator --json',
      'kb distill "papers/llm.md" --kb-name 论文库',
    ],
    run: cmdDocDistill,
  },
  {
    id: 'doc.reindex',
    path: ['doc', 'reindex'],
    group: 'doc',
    summary: '重新分块并向量化整库（应用新 embedding 配置后使用）',
    http: 'POST /api/v1/knowledge-bases/:kbId/reindex',
    flags: [
      ...kbFlags,
      { name: 'force', type: 'boolean', desc: '强制重建' },
    ],
    examples: ['kb doc reindex --kb-name 论文库 --force --json'],
    run: cmdDocReindex,
  },
  {
    id: 'doc.open',
    path: ['doc', 'open'],
    aliases: [['open']],
    group: 'doc',
    summary: '在 Windows 资源管理器中打开并选中文档/目录',
    http: 'GET /api/v1/knowledge-bases/:kbId + 本机 explorer.exe',
    positionals: [{ name: 'relPath', desc: '库内相对路径' }],
    flags: [
      { name: 'kb-name', type: 'string', desc: '知识库名称' },
      { name: 'kb-id', type: 'string', desc: '知识库 id' },
      { name: 'path', type: 'string', desc: '库内相对路径' },
    ],
    examples: ['kb doc open --kb-name 论文库 --path papers/llm.md'],
    run: cmdDocOpen,
  },
];
