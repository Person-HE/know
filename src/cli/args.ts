// src/cli/args.ts
// 极简参数解析：支持位置参数 + --flag value 与 --flag（布尔）两种形式。

export interface ParsedArgs {
  /** 位置参数（不含 --flag） */
  positionals: string[];
  /** flag -> 值；布尔 flag 为 true */
  flags: Record<string, string | boolean>;
}

/** 解析 argv（不含 node 与脚本路径）。 */
export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq !== -1) {
        flags[tok.slice(2, eq)] = tok.slice(eq + 1);
        continue;
      }
      const name = tok.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[name] = next;
        i++;
      } else {
        flags[name] = true;
      }
    } else {
      positionals.push(tok);
    }
  }

  return { positionals, flags };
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
