// src/cli/output.ts
// 统一输出：--json 时打印业务 data；否则调用 textFormatter，缺省退化为 JSON。

export function extractData(payload: unknown): unknown {
  if (payload && typeof payload === 'object' && 'data' in (payload as Record<string, unknown>)) {
    return (payload as { data: unknown }).data;
  }
  return payload;
}

export function wantJson(flags: Record<string, string | boolean>): boolean {
  return flags['json'] === true || flags['output'] === 'json';
}

export function printJson(data: unknown): void {
  process.stdout.write(JSON.stringify(data ?? null, null, 2) + '\n');
}

export function printLine(text: string): void {
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

export function printResult(
  data: unknown,
  asJson: boolean,
  textFormatter?: (d: unknown) => void,
): void {
  if (asJson || !textFormatter) {
    printJson(data);
    return;
  }
  textFormatter(data);
}

/** 把 API 包络中的 data 取出后按模式打印。 */
export function emit(
  payload: unknown,
  asJson: boolean,
  textFormatter?: (d: unknown) => void,
): void {
  printResult(extractData(payload), asJson, textFormatter);
}

export function asRecord(d: unknown): Record<string, unknown> {
  return d && typeof d === 'object' ? (d as Record<string, unknown>) : {};
}

export function asArray(d: unknown): unknown[] {
  if (Array.isArray(d)) return d;
  const rec = asRecord(d);
  if (Array.isArray(rec.items)) return rec.items;
  if (Array.isArray(rec.rows)) return rec.rows;
  return [];
}

export function s(v: unknown, fallback = ''): string {
  if (v === null || v === undefined) return fallback;
  return String(v);
}
