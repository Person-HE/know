#!/usr/bin/env node
// src/cli/index.ts
// CLI 适配层（F-012）：与 Electron 渲染进程并列的第二表现层。
// 零业务逻辑，全部通过本地 HTTP 调用既有 Controller。
import { parseArgs, strFlag, boolFlag } from './args';
import { createClient, watchProgress, ApiClient } from './http';
import { cmdQuery, cmdAdd, cmdDistill, cmdGraphGenerate, cmdGraphExport, cmdTaskList, cmdTaskProgress, cmdTaskPause, cmdTaskResume, cmdLs, cmdKbCreate, cmdKbReadonly } from './commands';

export const EXIT = {
  SUCCESS: 0,
  GENERIC: 1,
  PARAM: 2,
  SERVICE_UNAVAILABLE: 3,
  VERSION_MISMATCH: 4,
  PERMISSION: 5,
  TIMEOUT: 6,
} as const;

export class CliError extends Error {
  public exitCode: number;
  constructor(exitCode: number, message: string) {
    super(message);
    this.exitCode = exitCode;
  }
}

async function main(argv: string[]): Promise<number> {
  const [group, ...rest] = argv;
  if (!group) {
    printUsage();
    return EXIT.GENERIC;
  }

  try {
    switch (group) {
      case 'query':
        return await wrapKbCmd(rest, cmdQuery);
      case 'add':
        return await wrapKbCmd(rest, cmdAdd);
      case 'distill':
        return await wrapKbCmd(rest, cmdDistill);
      case 'graph': {
        const [sub, ...graphRest] = rest;
        if (sub === 'generate') return await wrapKbCmd(graphRest, cmdGraphGenerate);
        if (sub === 'export') return await wrapKbCmd(graphRest, cmdGraphExport);
        printUsage('graph 子命令必须为 generate 或 export');
        return EXIT.PARAM;
      }
      case 'task': {
        const [sub, ...taskRest] = rest;
        return await wrapTaskCmd(sub, taskRest);
      }
      case 'ls':
        return await wrapKbCmd(rest, cmdLs);
      case 'kb': {
        const [sub, ...kbRest] = rest;
        return await wrapKbCmd(kbRest, sub === 'create' ? cmdKbCreate : sub === 'readonly' ? cmdKbReadonly : null);
      }
      case 'help':
      case '--help':
      case '-h':
        printUsage();
        return EXIT.SUCCESS;
      default:
        printUsage(`未知命令：${group}`);
        return EXIT.PARAM;
    }
  } catch (err) {
    if (err instanceof CliError) {
      process.stderr.write(`kb: ${err.message}\n`);
      return err.exitCode;
    }
    process.stderr.write(`kb: 未知错误 ${(err as Error)?.message ?? String(err)}\n`);
    return EXIT.GENERIC;
  }
}

type KbCommand = (client: ApiClient, args: { positionals: string[]; flags: ReturnType<typeof parseArgs>['flags'] }, raw: string[]) => Promise<number>;

/** 需要 --kb-name 或调用需鉴权客户端的命令包装：初始化 client + 解析 args。 */
async function wrapKbCmd(argv: string[], fn: KbCommand | null): Promise<number> {
  if (!fn) {
    printUsage('kb 子命令必须为 create 或 readonly');
    return EXIT.PARAM;
  }
  const client = await createClient();
  if ('exit' in client) {
    process.stderr.write(`kb: ${client.msg}\n`);
    return client.exit;
  }
  const parsed = parseArgs(argv);
  return await fn(client, { positionals: parsed.positionals, flags: parsed.flags }, argv);
}

async function wrapTaskCmd(sub: string | undefined, args: string[]): Promise<number> {
  const client = await createClient();
  if ('exit' in client) {
    process.stderr.write(`kb: ${client.msg}\n`);
    return client.exit;
  }
  const parsed = parseArgs(args);
  switch (sub) {
    case 'list':
      return await cmdTaskList(client, { positionals: parsed.positionals, flags: parsed.flags });
    case 'progress':
      return await cmdTaskProgress(client, { positionals: parsed.positionals, flags: parsed.flags });
    case 'pause':
      return await cmdTaskPause(client, { positionals: parsed.positionals, flags: parsed.flags });
    case 'resume':
      return await cmdTaskResume(client, { positionals: parsed.positionals, flags: parsed.flags });
    default:
      printUsage('task 子命令必须为 list/progress/pause/resume');
      return EXIT.PARAM;
  }
}

function printUsage(extra?: string): void {
  if (extra) process.stdout.write(`${extra}\n`);
  process.stdout.write(`kb — KnowledgeBase CLI（F-012）

用法：
  kb query "<问题>" --kb-name "<库名>" [--json]
  kb add "<路径>" --kb-name "<库名>"
  kb distill "<路径>" --kb-name "<库名>"
  kb graph generate --kb-name "<库名>"
  kb graph export --kb-name "<库名>" [--format json|dot]
  kb task list [--status <s>]
  kb task progress <taskId> [--watch]
  kb task pause <taskId>
  kb task resume <taskId>
  kb ls [--kb-name "<库名>"]
  kb kb create <名称> [--readonly]
  kb kb readonly <库名> --on|--off

退出码：0 成功 / 1 通用失败 / 2 参数错误 / 3 服务未启动 / 4 版本不兼容 / 5 权限被拒 / 6 超时
`);
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(`kb: 致命错误 ${(err as Error)?.message ?? String(err)}\n`);
    process.exitCode = EXIT.GENERIC;
  });
