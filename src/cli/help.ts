// src/cli/help.ts
// 由命令元数据生成帮助文本：保证 `kb help` / `kb <cmd> --help` / 文档同源。
import type { CommandDef, FlagSpec, PositionalSpec } from './types';
import { ALL_COMMANDS, listGroups, serializeCatalog } from './commands';

const GROUP_TITLES: Record<string, string> = {
  system: '系统',
  kb: '知识库',
  doc: '文档',
  ai: 'AI 问答与聊天',
  graph: '知识图谱',
  task: '任务',
  draft: 'AI 草稿',
  profile: '画像与主题',
  cognition: '个人认知',
  personal: '个人经验蒸馏',
  cli: 'CLI 自身',
};

function formatPositional(p: PositionalSpec): string {
  const req = p.required ? '必填' : '可选';
  return `  <${p.name}>  [${req}]  ${p.desc}`;
}

function formatFlag(f: FlagSpec): string {
  const parts: string[] = [`  --${f.name}`];
  if (f.type === 'boolean') parts.push('[布尔]');
  else if (f.type === 'number') parts.push('<数字>');
  else if (f.type === 'string[]') parts.push('<列表>');
  else parts.push('<字符串>');

  if (f.required) parts.push('必填');
  if (f.default !== undefined) parts.push(`默认=${f.default}`);
  if (f.enum) parts.push(`可选=${f.enum.join('|')}`);
  if (f.repeatable) parts.push('可重复');
  parts.push(f.desc);
  return parts.join('  ');
}

export function formatCommandHelp(def: CommandDef): string {
  const lines: string[] = [];
  lines.push(`kb ${def.path.join(' ')} — ${def.summary}`);
  if (def.aliases && def.aliases.length) {
    lines.push(`别名：${def.aliases.map((a) => `kb ${a.join(' ')}`).join(' , ')}`);
  }
  lines.push('');
  lines.push('用法：');
  const pos = (def.positionals ?? [])
    .map((p) => (p.required ? `<${p.name}>` : `[${p.name}]`))
    .join(' ');
  const flagsHint = (def.flags ?? []).length ? ' [flags]' : '';
  lines.push(`  kb ${def.path.join(' ')}${pos ? ` ${pos}` : ''}${flagsHint}`);
  if (def.description) {
    lines.push('');
    lines.push('说明：');
    lines.push(`  ${def.description}`);
  }
  if (def.positionals && def.positionals.length) {
    lines.push('');
    lines.push('位置参数：');
    for (const p of def.positionals) lines.push(formatPositional(p));
  }
  if (def.flags && def.flags.length) {
    lines.push('');
    lines.push('参数：');
    for (const f of def.flags) lines.push(formatFlag(f));
  }
  if (def.http) {
    lines.push('');
    lines.push(`HTTP：${def.http}`);
  }
  if (def.examples && def.examples.length) {
    lines.push('');
    lines.push('示例：');
    for (const e of def.examples) lines.push(`  ${e}`);
  }
  lines.push('');
  lines.push('退出码：0 成功 / 1 通用失败 / 2 参数错误 / 3 服务未启动 / 4 版本不兼容 / 5 权限被拒 / 6 超时');
  return lines.join('\n');
}

export function formatRootHelp(filterGroup?: string): string {
  const groups = listGroups();
  const lines: string[] = [];
  lines.push('kb — Know 本地知识库 CLI（F-012）');
  lines.push('需桌面端/本地服务已启动；CLI 通过 %DATA%/.token 访问 127.0.0.1 本地 API。');
  lines.push('');
  lines.push('用法：');
  lines.push('  kb <command> [subcommand...] [args] [flags]');
  lines.push('  kb help [command...]     单条命令详细说明');
  lines.push('  kb commands [--json]     列出全部命令（--json 供程序/AI 消费）');
  lines.push('  kb version [--json]      CLI/API 版本信息');
  lines.push('');
  lines.push('常用入口：');
  lines.push('  kb system health         服务健康检查');
  lines.push('  kb kb list               知识库列表');
  lines.push('  kb ask "<问题>" --kb-name "<库名>"');
  lines.push('  kb doc list --kb-name "<库名>" --json');
  lines.push('  kb task list --json');
  lines.push('');

  const showGroups = filterGroup ? groups.filter((g) => g === filterGroup) : groups;
  for (const g of showGroups) {
    lines.push(`【${GROUP_TITLES[g] ?? g}】`);
    const cmds = ALL_COMMANDS.filter((c) => c.group === g);
    for (const c of cmds) {
      const alias = c.aliases && c.aliases[0] ? ` (kb ${c.aliases[0].join(' ')})` : '';
      lines.push(`  kb ${c.path.join(' ').padEnd(28)} ${c.summary}${alias}`);
    }
    lines.push('');
  }

  lines.push('全局参数（多数命令支持）：');
  lines.push('  --json                   输出完整 JSON（推荐外部程序/AI 使用）');
  lines.push('  --kb-name <库名>         按名称定位知识库');
  lines.push('  --kb-id <id>             按 id 定位知识库');
  lines.push('  --help / -h              打印当前命令帮助');
  lines.push('');
  lines.push('机器可读目录：kb commands --json');
  lines.push('详细文档：kb-tool/docs/CLI.md');
  lines.push('');
  lines.push('退出码：0 成功 / 1 通用失败 / 2 参数错误 / 3 服务未启动 / 4 版本不兼容 / 5 权限被拒 / 6 超时');
  return lines.join('\n');
}

export function formatCommandsList(asJson: boolean): string {
  if (asJson) {
    return JSON.stringify(
      {
        version: 1,
        exitCodes: {
          SUCCESS: 0,
          GENERIC: 1,
          PARAM: 2,
          SERVICE_UNAVAILABLE: 3,
          VERSION_MISMATCH: 4,
          PERMISSION: 5,
          TIMEOUT: 6,
        },
        groups: listGroups().map((g) => ({ id: g, title: GROUP_TITLES[g] ?? g })),
        commands: serializeCatalog(),
      },
      null,
      2,
    );
  }
  return formatRootHelp();
}
