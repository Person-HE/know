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

const client = axios.create({
  baseURL: apiBaseUrl,
  timeout: 30_000,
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

client.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  const token = readLocalToken();
  if (token) {
    config.headers.set('X-KB-Local-Token', token);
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

/** 启动时自动从后端获取 LocalToken 并存入 localStorage */
export async function bootstrapToken(): Promise<void> {
  if (readLocalToken()) return;
  const bootstrapUrl = window.kbBridge?.bootstrapUrl ?? '/internal/bootstrap';
  try {
    const res = await axios.get<{ token: string }>(bootstrapUrl);
    if (res.data?.token) {
      localStorage.setItem(TOKEN_KEY, res.data.token);
    }
  } catch {
    // 后端未启动时静默忽略，后续请求会 401
  }
}

export default client;
