// src/cli/args.ts
// 极简参数解析：位置参数 + --flag value / --flag / --flag=value。

export interface ParsedArgs {
  /** 位置参数（不含 --flag） */
  positionals: string[];
  /** flag -> 值；布尔 flag 为 true；同名重复 flag 收集为数组字符串（逗号拼接） */
  flags: Record<string, string | boolean>;
  /** 同名重复出现的 string flag（用于 --item k=v --item k2=v2） */
  multi: Record<string, string[]>;
}

/** 解析 argv（不含 node 与脚本路径）。 */
export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const multi: Record<string, string[]> = {};

  const pushFlag = (name: string, value: string | boolean): void => {
    if (typeof value === 'boolean') {
      flags[name] = value;
      return;
    }
    const prev = multi[name];
    if (prev) {
      prev.push(value);
    } else if (name in flags && typeof flags[name] === 'string') {
      multi[name] = [flags[name] as string, value];
    } else {
      multi[name] = [value];
    }
    flags[name] = value;
  };

  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq !== -1) {
        pushFlag(tok.slice(2, eq), tok.slice(eq + 1));
        continue;
      }
      const name = tok.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        pushFlag(name, next);
        i++;
      } else {
        pushFlag(name, true);
      }
    } else {
      positionals.push(tok);
    }
  }

  return { positionals, flags, multi };
}

/** 读取字符串 flag，缺失返回 undefined。 */
export function strFlag(f: ParsedArgs, name: string): string | undefined {
  const v = f.flags[name];
  return typeof v === 'string' ? v : undefined;
}

/** 读取布尔 flag。 */
export function boolFlag(f: ParsedArgs, name: string): boolean {
  return f.flags[name] === true;
}

/** 读取数字 flag；非法返回 undefined，由调用方报 PARAM。 */
export function numFlag(f: ParsedArgs, name: string): number | undefined {
  const v = strFlag(f, name);
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** 逗号分隔字符串 → 去空白数组；空串 → []。 */
export function csvList(v: string | undefined): string[] {
  if (!v) return [];
  return v
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** 重复 flag 或逗号列表 → string[]。 */
export function listFlag(f: ParsedArgs, name: string): string[] {
  const multi = f.multi[name];
  if (multi && multi.length > 0) {
    return multi.flatMap((x) => csvList(x));
  }
  return csvList(strFlag(f, name));
}

export { boolFlag as flagBool };
