#!/usr/bin/env node
// src/cli/index.ts
// CLI 入口：零业务逻辑，按命令目录分派到本地 HTTP API。
// 外部程序/AI：请优先 `kb commands --json` 获取完整命令与参数目录。
import { parseArgs } from './args';
import { createClient } from './http';
import { CliError, EXIT } from './exit';
import { findCommand } from './commands';
import type { CommandDef } from './types';
import { formatCommandHelp, formatRootHelp, formatCommandsList } from './help';

export { EXIT, CliError } from './exit';

const CLI_VERSION = '1.1.0';
const EXPECTED_API_VERSION = 'v1';

function print(text: string): void {
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

function helpTopicFromRest(rest: string[]): string | undefined {
  return rest.filter((x) => x && x !== 'kb').join(' ') || undefined;
}

function findHelpDef(topic: string): CommandDef | undefined {
  const parts = topic.split(/\s+/).filter(Boolean);
  const hit = findCommand(parts);
  return hit?.def;
}

async function runVersion(asJson: boolean): Promise<number> {
  const { healthProbe, readToken } = await import('./http');
  const tokenInfo = readToken();
  const health = tokenInfo ? await healthProbe(tokenInfo.port) : { ok: false };
  const payload = {
    cliVersion: CLI_VERSION,
    expectedApiVersion: EXPECTED_API_VERSION,
    serviceRunning: health.ok === true,
    apiVersion: health.apiVersion,
    port: tokenInfo?.port ?? null,
  };
  print(JSON.stringify(payload, null, 2));
  return health.ok === true || !asJson ? EXIT.SUCCESS : EXIT.SUCCESS;
}

async function runCommandDef(def: CommandDef, rest: string[]): Promise<number> {
  if (rest.includes('--help') || rest.includes('-h')) {
    print(formatCommandHelp(def));
    return EXIT.SUCCESS;
  }

  const client = await createClient(EXPECTED_API_VERSION);
  if ('exit' in client) {
    process.stderr.write(`kb: ${client.msg}\n`);
    return client.exit;
  }

  const parsed = parseArgs(rest);
  try {
    return await def.run(client, {
      positionals: parsed.positionals,
      flags: parsed.flags,
      multi: parsed.multi,
      parsed,
    });
  } catch (err) {
    if (err instanceof CliError) throw err;
    const message = (err as Error)?.message ?? String(err);
    // 命令内显式校验失败 → 参数错误；其余归通用失败
    const paramLike =
      /^\[P\]/.test(message) ||
      /缺少|不能同时|仅支持|至少提供|需为|不合法|不存在|未找到|格式应为|文件应为/.test(message);
    throw new CliError(paramLike ? EXIT.PARAM : EXIT.GENERIC, message);
  }
}

export async function main(argv: string[]): Promise<number> {
  const [group, ...rest] = argv;

  if (!group) {
    print(formatRootHelp());
    return EXIT.SUCCESS;
  }

  if (group === '--help' || group === '-h' || group === 'help') {
    const topic = helpTopicFromRest(rest);
    if (!topic) {
      print(formatRootHelp());
      return EXIT.SUCCESS;
    }
    const def = findHelpDef(topic);
    if (def) {
      print(formatCommandHelp(def));
    } else {
      print(`未找到命令：kb ${topic}\n`);
      print(formatRootHelp());
      return EXIT.PARAM;
    }
    return EXIT.SUCCESS;
  }

  if (group === 'commands') {
    const asJson = rest.includes('--json') || rest.includes('-j');
    print(formatCommandsList(asJson));
    return EXIT.SUCCESS;
  }

  if (group === 'version' || group === '--version' || group === '-V') {
    return runVersion(rest.includes('--json'));
  }

  // 兼容旧顶层 `kb ls`：
  //   kb ls --kb-name X  → 文档列表
  //   kb ls              → 知识库列表
  if (group === 'ls' && (rest.includes('--kb-name') || rest.includes('--kb-id') || rest.some((a) => a.startsWith('--kb-name=')))) {
    const docList = findCommand(['doc', 'list']);
    if (docList) return runCommandDef(docList.def, rest);
  }

  const found = findCommand([group, ...rest]);
  if (!found) {
    process.stderr.write(`kb: 未知命令：${group}${rest[0] ? ` ${rest[0]}` : ''}（kb help 查看用法）\n`);
    return EXIT.PARAM;
  }

  return runCommandDef(found.def, found.rest);
}

// 仅当直接执行时启动；便于单测 import
if (require.main === module) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      if (err instanceof CliError) {
        process.stderr.write(`kb: ${err.message}\n`);
        process.exitCode = err.exitCode;
        return;
      }
      process.stderr.write(`kb: 致命错误 ${(err as Error)?.message ?? String(err)}\n`);
      process.exitCode = EXIT.GENERIC;
    });
}
