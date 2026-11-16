import { toast } from 'sonner';

/**
 * Extract readable Chinese message from error shapes:
 * - structured { code, message, requestId } from the response interceptor
 * - axios err.response.data.message (ApiResponse envelope)
 * - plain Error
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

/** Unified error toast — write failures never go silent */
export function notifyError(err: unknown, fallback = '操作失败，请稍后重试'): void {
  toast.error(extractMessage(err) ?? fallback);
}

/** Unified success toast */
export function notifySuccess(msg: string): void {
  toast.success(msg);
}
