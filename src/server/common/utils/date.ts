// 安全日期序列化：避免损坏/非法日期（如种子数据写入的 ISO "Z" 串被 sqlite
// DATE 解析器识别为 Invalid Date）导致整个接口 500。优先用 Date 实例，
// 失效时回退解析原始字符串，再不行返回 null（契约允许 indexedAt 为空）。
export function toIsoString(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === 'string') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof value === 'number') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}
