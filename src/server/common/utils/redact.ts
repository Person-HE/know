// src/server/common/utils/redact.ts
import type { JsonObject } from '../types/JsonValue';

/**
 * 敏感值脱敏。规则：保留可识别前缀 + 4 个星号 + 末 4 位。
 *
 * | 输入                            | 输出            | 命中规则 |
 * |--------------------------------|-----------------|---------|
 * | 'sk-proj-9f2c8a1bZZZZabcd'     | 'sk-****abcd'   | 有 '-' 前缀 |
 * | 'lm-studio'                     | '****'          | 长度 < 8 |
 * | 'AIzaSyD1234567890abcd'         | 'AI****abcd'    | 无 '-'，取前 2 位 |
 * | ''                              | '****'          | 空串 |
 *
 * @param plain 明文敏感值
 * @returns 脱敏串，永不返回原文
 */
export function maskSecret(plain: string): string {
  if (plain.length < 8) {
    return '****';
  }
  const tail: string = plain.slice(-4);
  const dashIndex: number = plain.indexOf('-');
  const head: string =
    dashIndex > 0 && dashIndex <= 6 ? plain.slice(0, dashIndex + 1) : plain.slice(0, 2);
  return `${head}****${tail}`;
}

/** 键名黑名单：命中其一则整值脱敏 */
const SENSITIVE_KEYS: readonly string[] = [
  'apikey', 'api_key', 'token', 'localtoken', 'authorization',
  'secret', 'password', 'dek', 'masterkey',
];

/** 正文截断键名：命中则截断至前 64 字符并标注长度 */
const TRUNCATE_KEYS: readonly string[] = ['content', 'parsedtext', 'text', 'answer'];

/** Windows 用户名与 Bearer 头脱敏 */
export function redactPath(input: string): string {
  return input
    .replace(/([A-Za-z]:\\Users\\)([^\\]+)/g, '$1%USER%')
    .replace(/(\/Users\/)([^/]+)/g, '$1%USER%');
}

/**
 * 递归脱敏对象。用于 errorHandlerMiddleware 日志输出，杜绝密钥/明文落日志。
 * @param input 待脱敏对象
 * @param depth 当前递归深度，上限 5
 */
export function redactObject(input: JsonObject, depth = 0): JsonObject {
  if (depth >= 5) {
    return { _: '[DEPTH_LIMIT]' };
  }
  const out: JsonObject = {};
  for (const [k, v] of Object.entries(input)) {
    const lower = k.toLowerCase();
    if (SENSITIVE_KEYS.includes(lower)) {
      out[k] = '[REDACTED]';
      continue;
    }
    if (typeof v === 'string') {
      const s = TRUNCATE_KEYS.includes(lower) && v.length > 64
        ? `${v.slice(0, 64)}…(len=${v.length})`
        : v;
      out[k] = redactPath(s).replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer [REDACTED]');
      continue;
    }
    if (Array.isArray(v)) {
      const arr = v.length > 50 ? v.slice(0, 50) : v;
      out[k] = arr.map((e) =>
        typeof e === 'object' && e !== null && !Array.isArray(e)
          ? redactObject(e as JsonObject, depth + 1)
          : e,
      );
      continue;
    }
    if (typeof v === 'object' && v !== null) {
      out[k] = redactObject(v as JsonObject, depth + 1);
      continue;
    }
    out[k] = v;
  }
  return out;
}
