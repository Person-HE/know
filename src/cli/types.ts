// src/cli/types.ts
// 命令定义元数据：帮助文本与 `kb commands --json` 均由此生成，保证文档与实现同源。
import type { CmdCtx } from './helpers';
import type { ApiClient } from './http';

export type FlagType = 'string' | 'number' | 'boolean' | 'string[]';

export interface FlagSpec {
  /** 长选项名，不含 -- */
  name: string;
  type: FlagType;
  required?: boolean;
  default?: string;
  enum?: string[];
  desc: string;
  /** 是否可重复出现 */
  repeatable?: boolean;
}

export interface PositionalSpec {
  name: string;
  required?: boolean;
  desc: string;
}

export interface CommandDef {
  /** 稳定 id，如 "doc.list" */
  id: string;
  /** 命令路径，如 ["doc","list"] */
  path: string[];
  /** 兼容旧调用的顶层别名，如 [["ls"]] */
  aliases?: string[][];
  group: string;
  summary: string;
  description?: string;
  positionals?: PositionalSpec[];
  flags?: FlagSpec[];
  /** HTTP 映射，便于外部程序理解 */
  http?: string;
  examples?: string[];
  run: (client: ApiClient, ctx: CmdCtx) => Promise<number>;
}

export type CommandCatalog = CommandDef[];
