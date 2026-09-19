// src/cli/http.ts
// 极简 HTTP 客户端：零业务逻辑，仅通过本地 HTTP 调用服务端 Controller。
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

import { CliError, EXIT } from './exit';

export interface TokenInfo {
  port: number;
  token: string;
}

/** 数据目录：与服务端 KB_DATA_DIR 语义一致。 */
export function dataDir(): string {
  return (
    process.env.KB_DATA_DIR ??
    path.join(process.env.APPDATA ?? process.env.LOCALAPPDATA ?? os.homedir(), 'KnowledgeBase')
  );
}

/** %DATA%/.token 两行：port / token */
export function tokenFile(): string {
  return path.join(dataDir(), '.token');
}

/** 读取 .token 文件；不存在返回 null（调用方据此 exit 3）。 */
export function readToken(): TokenInfo | null {
  const file = tokenFile();
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return null;
  const port = Number(lines[0]);
  if (!Number.isInteger(port) || port <= 0) return null;
  return { port, token: lines[1] };
}

interface HttpResponse {
  status: number;
  body: string;
}

function request(
  port: number,
  token: string | undefined,
  method: string,
  urlPath: string,
  bodyObj?: unknown,
  timeoutMs = 200_000,
): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const payload = bodyObj === undefined ? undefined : JSON.stringify(bodyObj);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'X-KB-Local-Token': token } : {}),
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.from(c)));
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', (err) => reject(err));
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

/** 服务端统一响应包装：对象保留原样；非 JSON 返回字符串。 */
function unwrap(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

export interface ApiResponse {
  status: number;
  data: unknown;
  raw: string;
}

export interface ApiClient {
  port: number;
  token: string;
  /** 带鉴权的 API 调用（自动加 /api/v1 前缀与 X-KB-Local-Token），解析统一包装并映射退出码。 */
  api(method: string, apiPath: string, body?: unknown): Promise<ApiResponse>;
  /** 无鉴权内部路由（/internal/*）。 */
  internal(method: string, apiPath: string, body?: unknown): Promise<ApiResponse>;
}

/** 探活 /internal/health（无鉴权）。兼容包络与裸 HealthDto 两种形态。 */
export async function healthProbe(port: number): Promise<{ ok: boolean; apiVersion?: string; body?: unknown }> {
  try {
    const r = await request(port, undefined, 'GET', '/internal/health', undefined, 10_000);
    if (r.status !== 200) return { ok: false };
    const parsed = unwrap(r.body) as { apiVersion?: string; data?: { apiVersion?: string } };
    const apiVersion = parsed?.apiVersion ?? parsed?.data?.apiVersion;
    return { ok: true, apiVersion, body: parsed };
  } catch {
    return { ok: false };
  }
}

/**
 * 初始化客户端：读 .token → 探活 → 校验 apiVersion。
 * 失败时返回对应的退出码与提示（而非抛错），由调用方统一 exit。
 */
export async function createClient(needApiVersion = 'v1'): Promise<ApiClient | { exit: number; msg: string }> {
  const tokenInfo = readToken();
  if (!tokenInfo) {
    return { exit: EXIT.SERVICE_UNAVAILABLE, msg: `应用未启动（缺少令牌文件 ${tokenFile()}）` };
  }

  const h = await healthProbe(tokenInfo.port);
  if (!h.ok) {
    return { exit: EXIT.SERVICE_UNAVAILABLE, msg: `本地服务未启动（127.0.0.1:${tokenInfo.port}）` };
  }
  if (needApiVersion && h.apiVersion && h.apiVersion !== needApiVersion) {
    return {
      exit: EXIT.VERSION_MISMATCH,
      msg: `版本不兼容：CLI 期望 ${needApiVersion}，服务端为 ${h.apiVersion}`,
    };
  }

  return {
    port: tokenInfo.port,
    token: tokenInfo.token,
    async api(method, apiPath, body) {
      const res = await request(tokenInfo.port, tokenInfo.token, method, `/api/v1${apiPath}`, body);
      const parsed = unwrap(res.body);
      if (res.status !== 200 && res.status !== 201 && res.status !== 202) {
        const code = (parsed as { code?: string })?.code;
        throw new CliError(mapServerCode(code, res.status), describeFailure(code, parsed, res.status));
      }
      return { status: res.status, data: parsed, raw: res.body };
    },
    async internal(method, apiPath, body) {
      const res = await request(tokenInfo.port, tokenInfo.token, method, `/internal${apiPath}`, body);
      const parsed = unwrap(res.body);
      if (res.status < 200 || res.status >= 300) {
        const code = (parsed as { code?: string })?.code;
        throw new CliError(mapServerCode(code, res.status), describeFailure(code, parsed, res.status));
      }
      return { status: res.status, data: parsed, raw: res.body };
    },
  };
}

/** 由服务端错误码映射 CLI 退出码（§13.2）。 */
function mapServerCode(code: string | undefined, status: number): number {
  if (status === 401 || status === 403) return EXIT.PERMISSION;
  if (status === 404 || status === 400 || status === 422) return EXIT.PARAM;
  if (typeof code === 'string' && code.startsWith('AIF')) return EXIT.TIMEOUT;
  return EXIT.GENERIC;
}

function describeFailure(code: string | undefined, parsed: unknown, status: number): string {
  const message = (parsed as { message?: string })?.message;
  const userHint = message && typeof message === 'string' ? message : `HTTP ${status}`;
  return `[${code ?? 'E'}] ${userHint}`;
}

/** 轮询任务进度（--watch 每秒刷新）。 */
export async function watchProgress(
  client: ApiClient,
  taskId: string,
  opts: { watch: boolean },
): Promise<{ progressPct?: number; status?: string; payload?: unknown }> {
  if (!opts.watch) return {};
  const url = `/tasks/progress/${encodeURIComponent(taskId)}`;
  let last: { progressPct?: number; status?: string; payload?: unknown } = {};
  for (;;) {
    const res = await client.api('GET', url).catch(() => null);
    if (res) {
      const envelope = res.data as { data?: { progressPct?: number; status?: string } };
      const d = envelope?.data ?? (res.data as { progressPct?: number; status?: string });
      last = {
        progressPct: typeof d?.progressPct === 'number' ? d.progressPct : undefined,
        status: d?.status,
        payload: d,
      };
      const text = typeof last.progressPct === 'number' ? `${last.progressPct}%` : '?';
      process.stdout.write(`\r${text}`);
      if (last.status && last.status !== 'running' && last.status !== 'queued' && last.status !== 'paused') {
        process.stdout.write(` status=${last.status}\n`);
        return last;
      }
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}
