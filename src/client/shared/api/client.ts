import axios from 'axios';
import type { AxiosError, InternalAxiosRequestConfig } from 'axios';
import type { ApiResponse } from '@/shared/types';
import { notifyError } from '@/shared/utils/notify';

/**
 * API 基址：
 * - Electron 生产环境（file://）下，window.kbBridge 提供绝对后端地址；
 * - 浏览器 / Vite dev 下回退到相对路径（由 dev server 代理到后端）。
 */
const apiBaseUrl = window.kbBridge?.apiBaseUrl ?? '/api/v1';

const DEFAULT_TIMEOUT_MS = 30_000;
/**
 * 与后端 know-rag/config.py 的 ai_timeout_ms(180000) 对齐。
 * 实测（test-artifacts/e2e-final.log 的 request.done elapsed_ms）：
 *   GET  /api/v1/system-nodes/conflicts  41117ms / 54113ms
 *   POST /api/v1/system-nodes/generate   19734ms
 *   POST /api/v1/drafts                  18971ms
 * 旧的全局 30s 会把这些真实的本地 7B 生成请求提前 abort，服务端仍跑完，
 * 前端却只拿到「请求超时」——是真实的口径错配，不是性能优化。
 * 普通读写仍保持 30s 快速失败，只有确实走 LLM 的路径放宽。
 */
const AI_TIMEOUT_MS = 180_000;
const LLM_BACKED_PATHS: RegExp[] = [
  /\/ask$/,
  /\/drafts$/,
  /\/system-nodes\/generate$/,
  /\/system-nodes\/conflicts$/,
  /\/system-nodes\/merge$/,
  /\/cognitions\/capture$/,
  /\/cognitions\/refine$/,
  /\/cognitions\/draft\//,
  /\/profile\/onboarding\/(start|round)$/,
  /\/personal-distill\/distill$/,
  /\/knowledge-bases\/\d+\/distill$/,
  /\/cogkernel\/distill$/,
  /\/cogkernel\/precipitate$/,
  /\/cogkernel\/generate$/,
  /\/cogkernel\/verify$/,
  /\/cogkernel\/calibrate$/,
];

const client = axios.create({
  baseURL: apiBaseUrl,
  timeout: DEFAULT_TIMEOUT_MS,
  headers: {
    'Content-Type': 'application/json',
  },
});

/**
 * Canonical LocalToken storage key.
 * Also accepts legacy `kb_local_token` written by early client bootstrap code.
 */
const TOKEN_KEY = 'kb-local-token';
const LEGACY_TOKEN_KEY = 'kb_local_token';

function readLocalToken(): string | null {
  return localStorage.getItem(TOKEN_KEY) ?? localStorage.getItem(LEGACY_TOKEN_KEY);
}

/**
 * 首个 API 请求必须等引导令牌返回，否则 React 组件一挂载就发的那批请求会
 * 裸奔 401（虽能自愈重试，但控制台与网络层会留下真实的 4xx 噪声）。
 * 用全局 axios 拉取，不经过 client 自身的拦截器，不存在循环等待。
 */
let tokenReady: Promise<void> | null = null;

function ensureTokenReady(): Promise<void> {
  if (!tokenReady) {
    tokenReady = refreshLocalToken().then(() => undefined).catch(() => undefined);
  }
  return tokenReady;
}

client.interceptors.request.use(async (config: InternalAxiosRequestConfig) => {
  await ensureTokenReady();
  const token = readLocalToken();
  if (token) {
    config.headers.set('X-KB-Local-Token', token);
  }
  const path = (config.url ?? '').split('?')[0];
  if (config.timeout === DEFAULT_TIMEOUT_MS && LLM_BACKED_PATHS.some((re) => re.test(path))) {
    config.timeout = AI_TIMEOUT_MS;
  }
  return config;
});

client.interceptors.response.use(
  (response) => {
    // Blob / ArrayBuffer 响应（文件导出等）不按 JSON 信封解析
    if (response.config.responseType === 'blob' || response.config.responseType === 'arraybuffer') {
      return response;
    }
    const body = response.data as ApiResponse<unknown>;
    if (body.code !== 'OK') {
      return Promise.reject({
        code: body.code,
        message: body.message,
        requestId: body.requestId,
      });
    }
    return response;
  },
  (error: AxiosError<ApiResponse<unknown>>) => {
    const config = error.config as (InternalAxiosRequestConfig & { _tokenRetried?: boolean }) | undefined;
    // LocalToken 401 自愈：后端重启令牌轮换后，自动重新拉取并重试一次
    if (
      error.response?.status === 401 &&
      (error.response.data as ApiResponse<unknown> | undefined)?.code === 'SYSA002' &&
      config &&
      !config._tokenRetried
    ) {
      config._tokenRetried = true;
      return refreshLocalToken().then((ok) => {
        if (ok) return client(config);
        notifyError({ message: '本地令牌已失效，请重启应用以恢复访问' });
        return Promise.reject(error);
      });
    }

    if (error.response) {
      const body = error.response.data;
      if (body && body.code) {
        return Promise.reject({
          code: body.code,
          message: body.message,
          requestId: body.requestId,
        });
      }
      return Promise.reject({
        code: 'SYSF002',
        message: `请求失败 (${error.response.status})`,
        requestId: '',
      });
    }
    if (error.code === 'ECONNABORTED') {
      return Promise.reject({
        code: 'AIF001',
        message: '请求超时，请稍后重试',
        requestId: '',
      });
    }
    return Promise.reject({
      code: 'SYSF002',
      message: '网络连接失败，请检查服务状态',
      requestId: '',
    });
  },
);

/** 重新从后端引导接口获取 LocalToken 并写入 localStorage，成功返回 true */
export async function refreshLocalToken(): Promise<boolean> {
  const bootstrapUrl = window.kbBridge?.bootstrapUrl ?? '/internal/bootstrap';
  try {
    const res = await axios.get<{ token: string }>(bootstrapUrl);
    if (res.data?.token) {
      localStorage.setItem(TOKEN_KEY, res.data.token);
      localStorage.removeItem(LEGACY_TOKEN_KEY);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** 启动时获取 LocalToken；与所有请求共享同一次引导，避免重复拉取 */
export async function bootstrapToken(): Promise<void> {
  await ensureTokenReady();
}

export default client;
