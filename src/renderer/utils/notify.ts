import { toast } from 'sonner';

/**
 * 从各类错误对象中提取可读中文文案。
 * 覆盖三种来源：
 * - 响应拦截器抛出的结构化错误 { code, message, requestId }
 * - axios 错误 err.response.data.message（ApiResponse 信封）
 * - 普通 Error
 */
function extractMessage(err: unknown): string | undefined {
  if (!err) return undefined;
  if (typeof err === 'object') {
    const e = err as Record<string, unknown>;
    if (typeof e.message === 'string' && e.message) return e.message;
    const resp = e.response as { data?: { message?: string } } | undefined;
    if (resp?.data?.message) return resp.data.message;
    if (e.code === 'ECONNABORTED') return '请求超时，请稍后重试';
  }
  if (err instanceof Error) return err.message;
  return undefined;
}

/** 统一错误提示：杜绝写操作静默失败 */
export function notifyError(err: unknown, fallback = '操作失败，请稍后重试'): void {
  toast.error(extractMessage(err) ?? fallback);
}

/** 统一成功提示 */
export function notifySuccess(msg: string): void {
  toast.success(msg);
}
