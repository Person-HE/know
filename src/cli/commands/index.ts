// src/cli/commands/index.ts
// 全部命令实现聚合注册。外部程序/AI 的唯一发现入口：`kb commands --json`。
import type { CommandDef } from '../types';
import { systemCommands } from './system';
import { kbCommands } from './kb';
import { documentCommands } from './document';
import { aiCommands } from './ai';
import { graphCommands } from './graph';
import { taskCommands } from './task';
import { draftCommands } from './draft';
import { profileCommands } from './profile';
import { cognitionCommands } from './cognition';
import { personalCommands } from './personal';

export const ALL_COMMANDS: CommandDef[] = [
  ...systemCommands,
  ...kbCommands,
  ...documentCommands,
  ...aiCommands,
  ...graphCommands,
  ...taskCommands,
  ...draftCommands,
  ...profileCommands,
  ...cognitionCommands,
  ...personalCommands,
];

export function commandPathKey(path: string[]): string {
  return path.join(' ');
}

export function findCommand(
  argvHead: string[],
  commands: CommandDef[] = ALL_COMMANDS,
): { def: CommandDef; rest: string[] } | null {
  if (argvHead.length === 0) return null;

  // 优先最长路径匹配（doc list 优于 doc）
  const sorted = [...commands].sort((a, b) => b.path.length - a.path.length);

  for (const def of sorted) {
    if (def.path.length <= argvHead.length) {
      const head = argvHead.slice(0, def.path.length);
      if (def.path.every((p, i) => p === head[i])) {
        return { def, rest: argvHead.slice(def.path.length) };
      }
    }
    if (def.aliases) {
      for (const alias of def.aliases) {
        if (alias.length <= argvHead.length) {
          const head = argvHead.slice(0, alias.length);
          if (alias.every((p, i) => p === head[i])) {
            return { def, rest: argvHead.slice(alias.length) };
          }
        }
      }
    }
  }

  return null;
}

export function listGroups(commands: CommandDef[] = ALL_COMMANDS): string[] {
  const seen: string[] = [];
  for (const c of commands) {
    if (!seen.includes(c.group)) seen.push(c.group);
  }
  return seen;
}

/** 供 `kb commands --json` 输出的机器可读目录（去掉 run 函数）。 */
export function serializeCatalog(commands: CommandDef[] = ALL_COMMANDS): unknown[] {
  return commands.map((c) => ({
    id: c.id,
    path: c.path,
    aliases: c.aliases ?? [],
    group: c.group,
    summary: c.summary,
    description: c.description,
    positionals: c.positionals ?? [],
    flags: c.flags ?? [],
    http: c.http,
    examples: c.examples ?? [],
  }));
}
