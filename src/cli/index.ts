#!/usr/bin/env node
// src/cli/index.ts
// CLI 适配层（F-012）：与 Electron 渲染进程并列的第二表现层。
// 零业务逻辑，全部通过本地 HTTP 调用既有 Controller。
import { parseArgs } from './args';
import { createClient, watchProgress, ApiClient } from './http';
import {
  cmdQuery,
  cmdAdd,
  cmdDistill,
  cmdGraphGenerate,
  cmdGraphExport,
  cmdTaskList,
  cmdTaskProgress,
  cmdTaskPause,
  cmdTaskResume,
  cmdTaskCancel,
  cmdLs,
  cmdKbCreate,
  cmdKbList,
  cmdKbRemove,
  cmdKbReadonly,
  cmdTree,
  cmdOpen,
} from './commands';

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

/** 单条命令的用法说明（kb help <command> 与参数错误时回显） */
const HELP: Record<string, string> = {
  query: `kb query "<问题>" --kb-name "<库名>" [--top-k <n>] [--json]
  在指定知识库内提问（检索 + AI 作答）。
  --top-k    引用条数（1-50，默认 5）
  --json     输出完整 JSON（含引用）`,
  add: `kb add "<路径>" --kb-name "<库名>" [--no-recursive]
  导入库内相对路径（"" 或 "/" 表示整库）。
  路径为知识库内相对路径；整库导入传 "/"。
  --no-recursive  仅导入该层，不递归子目录`,
  distill: `kb distill "<相对路径>" --kb-name "<库名>"
  对指定文档发起蒸馏（AI 摘要）。路径为文档在库内的相对路径，
  可用 kb ls --kb-name "<库名>" 查看文档列表。`,
  graph: `kb graph generate --kb-name "<库名>"     生成/增量更新知识图谱
  kb graph export --kb-name "<库名>" [--format json|dot]  导出图谱`,
  task: `kb task list [--status <s>]              任务列表
  kb task progress <taskId> [--watch]      查询进度（--watch 持续刷新）
  kb task pause <taskId>                   暂停任务
  kb task resume <taskId>                  恢复任务
  kb task cancel <taskId>                  取消任务`,
  ls: `kb ls                                    列出全部知识库
  kb ls --kb-name "<库名>"                 列出该库文档（docId / 路径 / 状态）`,
  kb: `kb kb create <名称> [--desc "<描述>"]     创建知识库（应用托管目录 %DATA%/<名称>）
  kb kb list                               列出知识库
  kb kb remove <名称> [--yes]              删除知识库（--yes 跳过确认）
  kb kb readonly <库名> --on|--off         设置/解除只读`,
  tree: `kb tree --kb-name "<库名>" [--files] [--depth <n>]
  树形展示知识库目录结构（默认仅目录，--files 含文件）。`,
  open: `kb open "<相对路径>" --kb-name "<库名>"
  在 Windows 资源管理器中打开文档/文件夹所在位置并选中（与桌面端「打开所在位置」一致）。`,
};

function printCommandHelp(name: string): void {
  const text = HELP[name];
  process.stdout.write(`${text ?? `未知命令：${name}`}\n`);
}

function printUsage(extra?: string): void {
  if (extra) process.stdout.write(`${extra}\n`);
  process.stdout.write(`kb — KnowledgeBase CLI（F-012，需桌面端/服务端已启动）

用法：
  kb query "<问题>" --kb-name "<库名>" [--top-k <n>] [--json]
  kb add "<路径>" --kb-name "<库名>" [--no-recursive]
  kb distill "<相对路径>" --kb-name "<库名>"
  kb tree --kb-name "<库名>" [--files] [--depth <n>]
  kb open "<相对路径>" --kb-name "<库名>"
  kb graph generate --kb-name "<库名>"
  kb graph export --kb-name "<库名>" [--format json|dot]
  kb task list [--status <s>]
  kb task progress <taskId> [--watch]
  kb task pause|resume|cancel <taskId>
  kb ls [--kb-name "<库名>"]
  kb kb create <名称> [--desc "<描述>"]
  kb kb list
  kb kb remove <名称> [--yes]
  kb kb readonly <库名> --on|--off

帮助：
  kb help                 本总览
  kb help <command>       单条命令详细说明（如 kb help query）

退出码：0 成功 / 1 通用失败 / 2 参数错误 / 3 服务未启动 / 4 版本不兼容 / 5 权限被拒 / 6 超时
`);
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
        return await wrapKbCmd(rest, cmdQuery, 'query');
      case 'add':
        return await wrapKbCmd(rest, cmdAdd, 'add');
      case 'distill':
        return await wrapKbCmd(rest, cmdDistill, 'distill');
      case 'graph': {
        const [sub, ...graphRest] = rest;
        if (sub === 'generate') return await wrapKbCmd(graphRest, cmdGraphGenerate, 'graph');
        if (sub === 'export') return await wrapKbCmd(graphRest, cmdGraphExport, 'graph');
        printUsage('graph 子命令必须为 generate 或 export');
        return EXIT.PARAM;
      }
      case 'task': {
        const [sub, ...taskRest] = rest;
        return await wrapTaskCmd(sub, taskRest);
      }
      case 'ls':
        return await wrapKbCmd(rest, cmdLs, 'ls');
      case 'tree':
        return await wrapKbCmd(rest, cmdTree, 'tree');
      case 'open':
        return await wrapKbCmd(rest, cmdOpen, 'open');
      case 'kb': {
        const [sub, ...kbRest] = rest;
        const fn =
          sub === 'create'
            ? cmdKbCreate
            : sub === 'readonly'
              ? cmdKbReadonly
              : sub === 'list'
                ? cmdKbList
                : sub === 'remove'
                  ? cmdKbRemove
                  : null;
        if (!fn) {
          printUsage('kb 子命令必须为 create | list | remove | readonly');
          return EXIT.PARAM;
        }
        return await wrapKbCmd(kbRest, fn, sub);
      }
      case 'help':
      case '--help':
      case '-h': {
        const topic = rest[0];
        if (topic) {
          printCommandHelp(topic === 'kb' && rest[1] ? rest[1] : topic);
          return EXIT.SUCCESS;
        }
        printUsage();
        return EXIT.SUCCESS;
      }
      default:
        printUsage(`未知命令：${group}（kb help 查看用法）`);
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
async function wrapKbCmd(argv: string[], fn: KbCommand | null, helpTopic: string): Promise<number> {
  if (!fn) {
    printCommandHelp(helpTopic);
    return EXIT.PARAM;
  }
  // <command> --help / -h：打印该命令帮助后退出
  if (argv.includes('--help') || argv.includes('-h')) {
    printCommandHelp(helpTopic);
    return EXIT.SUCCESS;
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
  if (sub === undefined || args.includes('--help') || args.includes('-h')) {
    printCommandHelp('task');
    return sub === undefined ? EXIT.PARAM : EXIT.SUCCESS;
  }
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
    case 'cancel':
      return await cmdTaskCancel(client, { positionals: parsed.positionals, flags: parsed.flags });
    default:
      printUsage('task 子命令必须为 list/progress/pause/resume/cancel');
      return EXIT.PARAM;
  }
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(`kb: 致命错误 ${(err as Error)?.message ?? String(err)}\n`);
    process.exitCode = EXIT.GENERIC;
  });
