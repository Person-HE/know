// src/cli/commands/personal.ts
// 个人经验蒸馏：扫描来源 / 预览蒸馏 / 导入个人知识库。
import fs from 'node:fs';
import path from 'node:path';

import type { CommandDef } from '../types';
import { emit, printLine, asArray, asRecord, s } from '../output';
import { ctxFlag, ctxBool } from '../helpers';
import { listFlag } from '../args';
import type { ApiClient } from '../http';

const jsonFlag = [{ name: 'json', type: 'boolean' as const, desc: '输出完整 JSON' }];

function sourcesAndFiles(ctx: Parameters<CommandDef['run']>[1]): {
  sources?: string[];
  files?: string[];
} {
  const sources = listFlag(ctx.parsed, 'sources');
  const files = listFlag(ctx.parsed, 'files');
  return {
    ...(sources.length ? { sources } : {}),
    ...(files.length ? { files } : {}),
  };
}

async function cmdPersonalScan(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const body = sourcesAndFiles(ctx);
  const res = await client.api('POST', '/personal-distill/scan', body);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    const sources = asArray(r.sources ?? []);
    printLine(`sources=${sources.length}`);
    for (const src of sources) {
      const sr = asRecord(src);
      const files = sr.files as unknown[] | undefined;
      printLine(`  ${s(sr.path ?? sr.name)} files=${s(sr.fileCount ?? files?.length)}`);
    }
    const files = asArray(r.files ?? r.candidates ?? []);
    printLine(`candidateFiles=${files.length}`);
    for (const f of files.slice(0, 50)) {
      printLine(`  ${s(asRecord(f).path ?? f)}`);
    }
    if (files.length > 50) printLine(`  ... +${files.length - 50} more`);
  });
  return 0;
}

async function cmdPersonalDistill(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const body = sourcesAndFiles(ctx);
  const res = await client.api('POST', '/personal-distill/distill', body);
  const asJson = ctxBool(ctx, 'json');
  if (asJson) {
    emit(res.data, true);
    return 0;
  }
  const d = asRecord(asRecord(res.data).data);
  const md = s(d.markdown);
  if (md) process.stdout.write(md.endsWith('\n') ? md : `${md}\n`);
  else printLine(JSON.stringify(d, null, 2));
  return 0;
}

async function cmdPersonalImport(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const body: Record<string, unknown> = sourcesAndFiles(ctx);
  const mdFile = ctxFlag(ctx, 'markdown-file');
  const markdown = ctxFlag(ctx, 'markdown');
  if (mdFile !== undefined) {
    const abs = path.resolve(mdFile);
    if (!fs.existsSync(abs)) throw new Error(`文件不存在：${abs}`);
    body.markdown = fs.readFileSync(abs, 'utf8');
  } else if (markdown !== undefined) {
    body.markdown = markdown;
  }
  if (Object.keys(body).length === 0) {
    throw new Error('至少提供 --sources / --files / --markdown / --markdown-file 之一');
  }
  const res = await client.api('POST', '/personal-distill/import', body);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

export const personalCommands: CommandDef[] = [
  {
    id: 'personal.scan',
    path: ['personal', 'scan'],
    group: 'personal',
    summary: '扫描个人经验来源目录与候选 .md',
    description: '不传 --sources 时使用服务端白名单默认来源。',
    http: 'POST /api/v1/personal-distill/scan',
    flags: [
      ...jsonFlag,
      { name: 'sources', type: 'string', desc: '来源目录列表，逗号分隔' },
    ],
    examples: ['kb personal scan --json', 'kb personal scan --sources "D:/notes,D:/journal"'],
    run: cmdPersonalScan,
  },
  {
    id: 'personal.distill',
    path: ['personal', 'distill'],
    group: 'personal',
    summary: '预览个人经验蒸馏结果（不落盘）',
    http: 'POST /api/v1/personal-distill/distill',
    flags: [
      ...jsonFlag,
      { name: 'sources', type: 'string', desc: '来源目录列表' },
      { name: 'files', type: 'string', desc: '显式文件路径列表，逗号分隔' },
    ],
    examples: ['kb personal distill --files "D:/notes/a.md,D:/notes/b.md"'],
    run: cmdPersonalDistill,
  },
  {
    id: 'personal.import',
    path: ['personal', 'import'],
    group: 'personal',
    summary: '将蒸馏结果导入「个人知识库」',
    description: '可直接传 markdown，或从 sources/files 现场蒸馏后导入。',
    http: 'POST /api/v1/personal-distill/import',
    flags: [
      ...jsonFlag,
      { name: 'markdown', type: 'string', desc: '直接写入的 Markdown 正文' },
      { name: 'markdown-file', type: 'string', desc: '从本地 Markdown 文件读取' },
      { name: 'sources', type: 'string', desc: '来源目录列表' },
      { name: 'files', type: 'string', desc: '文件路径列表' },
    ],
    examples: [
      'kb personal import --markdown-file ./distill.md --json',
      'kb personal import --sources "D:/notes" --json',
    ],
    run: cmdPersonalImport,
  },
];
