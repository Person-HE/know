// src/cli/helpers.ts
// 命令公共解析：kbId / docId / 校验 / 文件读取。
import fs from 'node:fs';
import path from 'node:path';

import type { ApiClient } from './http';
import { EXIT, CliError } from './exit';
import { strFlag, numFlag } from './args';
import type { ParsedArgs } from './args';
import { asRecord } from './output';

export interface KbEntry {
  id: number;
  name?: string;
  description?: string | null;
  isReadonly?: boolean;
  readonly?: boolean;
  docCount?: number;
  totalSizeBytes?: number;
}

export interface CmdCtx {
  positionals: string[];
  flags: ParsedArgs['flags'];
  multi: ParsedArgs['multi'];
  parsed: ParsedArgs;
}

export function ctxFlag(ctx: CmdCtx, name: string): string | undefined {
  return strFlag(ctx.parsed, name);
}

export function ctxBool(ctx: CmdCtx, name: string): boolean {
  return ctx.flags[name] === true;
}

export function ctxNum(ctx: CmdCtx, name: string): number | undefined {
  return numFlag(ctx.parsed, name);
}

export function requireString(value: string | undefined, usage: string): string {
  if (value === undefined || value === '') {
    throw new CliError(EXIT.PARAM, `[P] 缺少参数：${usage}`);
  }
  return value;
}

export function optionalInt(
  value: number | undefined,
  flag: string,
  opts: { min?: number; max?: number; default?: number },
): number | undefined {
  if (value === undefined) return opts.default;
  if (!Number.isFinite(value)) {
    throw new CliError(EXIT.PARAM, `[P] --${flag} 必须为数字`);
  }
  if (opts.min !== undefined && value < opts.min) {
    throw new CliError(EXIT.PARAM, `[P] --${flag} 不得小于 ${opts.min}`);
  }
  if (opts.max !== undefined && value > opts.max) {
    throw new CliError(EXIT.PARAM, `[P] --${flag} 不得大于 ${opts.max}`);
  }
  return value;
}

export function optionalFloat(
  value: number | undefined,
  flag: string,
  opts: { min?: number; max?: number; default?: number },
): number | undefined {
  return optionalInt(value, flag, opts);
}

export function requireEnum<T extends string>(
  value: string | undefined,
  flag: string,
  allowed: readonly T[],
  fallback?: T,
): T | undefined {
  if (value === undefined) return fallback;
  if (!(allowed as readonly string[]).includes(value)) {
    throw new CliError(EXIT.PARAM, `[P] --${flag} 仅支持：${allowed.join(' | ')}`);
  }
  return value as T;
}

export async function listKbs(client: ApiClient): Promise<KbEntry[]> {
  const res = await client.api('GET', '/knowledge-bases');
  const envelope = res.data as { data?: KbEntry[] | { items?: KbEntry[] } };
  const d = envelope?.data;
  if (Array.isArray(d)) return d;
  if (d && typeof d === 'object' && Array.isArray((d as { items?: KbEntry[] }).items)) {
    return (d as { items: KbEntry[] }).items;
  }
  return [];
}

export async function resolveKb(client: ApiClient, ctx: CmdCtx): Promise<KbEntry> {
  const byId = ctxFlag(ctx, 'kb-id');
  const byName = ctxFlag(ctx, 'kb-name') ?? (ctx.flags['kb'] as string | undefined);
  const kbs = await listKbs(client);

  if (byId) {
    const id = Number(byId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new CliError(EXIT.PARAM, '[P] --kb-id 必须为正整数');
    }
    const hit = kbs.find((k) => k.id === id);
    if (!hit) throw new CliError(EXIT.PARAM, `[P] 未找到知识库 id=${byId}`);
    return hit;
  }

  if (!byName || typeof byName !== 'string') {
    throw new CliError(EXIT.PARAM, '[P] 缺少 --kb-name "<库名>" 或 --kb-id <id>');
  }

  const hit = kbs.find((k) => k.name === byName);
  if (!hit) throw new CliError(EXIT.PARAM, `[P] 未找到知识库：${byName}`);
  return hit;
}

export async function requireKbId(client: ApiClient, ctx: CmdCtx): Promise<number> {
  return (await resolveKb(client, ctx)).id;
}

/** 位置参数或 --path/--doc 指定的库内相对路径。 */
export function requirePathArg(ctx: CmdCtx, usage: string): string {
  const p = ctx.positionals.join(' ').trim() || (ctxFlag(ctx, 'path') ?? '');
  if (!p) throw new CliError(EXIT.PARAM, `[P] 缺少路径：${usage}`);
  return p;
}

export function normalizeRelPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

export interface DocListItem {
  id?: string;
  name?: string;
  relPath?: string;
  parseStatus?: string;
  status?: string;
}

export async function listDocumentsPage(
  client: ApiClient,
  kbId: number,
  pageSize = 200,
  page = 1,
): Promise<DocListItem[]> {
  const res = await client.api(
    'GET',
    `/knowledge-bases/${kbId}/documents?pageSize=${pageSize}&page=${page}`,
  );
  const envelope = res.data as { data?: { items?: DocListItem[] } | DocListItem[] };
  const d = envelope?.data;
  if (Array.isArray(d)) return d;
  if (d && Array.isArray((d as { items?: DocListItem[] }).items)) {
    return (d as { items: DocListItem[] }).items;
  }
  return [];
}

/** 相对路径/文件名 → docId。也接受已是 UUID 形态的 docId 直接透传。 */
export async function resolveDocId(
  client: ApiClient,
  kbId: number,
  raw: string,
): Promise<string> {
  const norm = normalizeRelPath(raw);
  if (!norm) {
    throw new CliError(EXIT.PARAM, '[P] 文档路径不能为空');
  }
  // 已是服务端文档 id（UUID 或长 hex）时直接使用
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(norm)) {
    return norm;
  }

  const docs = await listDocumentsPage(client, kbId, 200, 1);
  const lower = norm.toLowerCase();
  const hit =
    docs.find((d) => (d.relPath ?? '') === norm) ??
    docs.find((d) => (d.relPath ?? '').toLowerCase() === lower) ??
    docs.find((d) => d.name === norm) ??
    docs.find((d) => (d.name ?? '').toLowerCase() === lower);

  if (!hit?.id) {
    throw new CliError(
      EXIT.PARAM,
      `[P] 未找到文档：${raw}（可用 kb doc list --kb-name "<库名>" 查看文档列表）`,
    );
  }
  return hit.id;
}

export async function resolveDocIdFromCtx(
  client: ApiClient,
  kbId: number,
  ctx: CmdCtx,
  usage: string,
): Promise<string> {
  const raw = requirePathArg(ctx, usage);
  return resolveDocId(client, kbId, raw);
}

export function readTextFromFileOrFlag(
  ctx: CmdCtx,
  opts: { fileFlag?: string; contentFlag?: string; allowStdin?: boolean },
): string {
  const fileFlag = opts.fileFlag ?? 'file';
  const contentFlag = opts.contentFlag ?? 'content';
  const filePath = ctxFlag(ctx, fileFlag);
  const content = ctxFlag(ctx, contentFlag);
  if (filePath !== undefined && content !== undefined) {
    throw new CliError(EXIT.PARAM, `[P] --${fileFlag} 与 --${contentFlag} 不能同时使用`);
  }
  if (filePath !== undefined) {
    const abs = path.resolve(filePath);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new CliError(EXIT.PARAM, `[P] 文件不存在：${abs}`);
    }
    return fs.readFileSync(abs, 'utf8');
  }
  if (content !== undefined) return content;
  if (opts.allowStdin !== false && !process.stdin.isTTY) {
    return fs.readFileSync(0, 'utf8');
  }
  throw new CliError(EXIT.PARAM, `[P] 缺少内容：请提供 --${fileFlag} 或 --${contentFlag}`);
}

export function requireYes(ctx: CmdCtx, prompt: string): void {
  if (ctxBool(ctx, 'yes')) return;
  throw new CliError(EXIT.PARAM, prompt);
}

export function dataOf(payload: unknown): unknown {
  return asRecord(payload).data;
}

export function queryString(params: Record<string, string | number | boolean | undefined>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === '') continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}
