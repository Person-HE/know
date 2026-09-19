// src/cli/commands/system.ts
// 系统：健康检查、磁盘、设置、Ollama 状态。
import type { CommandDef } from '../types';
import { emit, printLine, asArray, asRecord, s } from '../output';
import { ctxFlag, ctxBool } from '../helpers';
import { listFlag } from '../args';
import type { ApiClient } from '../http';

const SETTINGS_KEYS = [
  'ai.provider',
  'ai.embeddingProvider',
  'ai.baseUrl',
  'ai.apiKey',
  'ai.chatModel',
  'ai.embeddingModel',
  'ai.embeddingBaseUrl',
  'ai.timeoutMs',
  'app.maxConcurrentTasks',
  'app.diskWarnThresholdBytes',
  'app.logLevel',
  'profile.onboardingRounds',
] as const;

async function cmdHealth(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const res = await client.internal('GET', '/health');
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(`status=${s(r.status)}`);
    printLine(`apiVersion=${s(r.apiVersion)} appVersion=${s(r.appVersion)}`);
    printLine(`db=${s(r.db)} vectorDb=${s(r.vectorDb)}`);
    printLine(`diskFreeBytes=${s(r.diskFreeBytes)} diskWarning=${s(r.diskWarning)}`);
    printLine(`runningTasks=${s(r.runningTasks)} queuedTasks=${s(r.queuedTasks)}`);
    printLine(`uptimeSeconds=${s(r.uptimeSeconds)}`);
    printLine(`checkedAt=${s(r.checkedAt)}`);
    printLine(`port=${client.port}`);
  });
  return 0;
}

async function cmdDisk(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const res = await client.api('GET', '/system/disk');
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(
      `freeBytes=${s(r.freeBytes)} totalBytes=${s(r.totalBytes)} warning=${s(r.warning)}`,
    );
  });
  return 0;
}

async function cmdOllamaStatus(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const res = await client.internal('GET', '/ollama-status');
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(
      `status=${s(r.status)} modelReady=${s(r.modelReady)} ollamaUrl=${s(r.ollamaUrl)}`,
    );
  });
  return 0;
}

async function cmdSettingsGet(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const res = await client.api('GET', '/system/settings');
  const asJson = ctxBool(ctx, 'json');
  const keyFilter = ctxFlag(ctx, 'key');
  emit(res.data, asJson, (d) => {
    const items = asArray(d);
    const rows = keyFilter ? items.filter((it) => s(asRecord(it).key) === keyFilter) : items;
    printLine('key\ttype\tisSecret\tvalue\tdescription');
    for (const it of rows) {
      const r = asRecord(it);
      printLine(
        `${s(r.key)}\t${s(r.type)}\t${s(r.isSecret)}\t${s(r.value)}\t${s(r.description)}`,
      );
    }
  });
  return 0;
}

function coerceSettingValue(raw: string): string | number | boolean | null {
  if (raw === 'null') return null;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  return raw;
}

async function cmdSettingsSet(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const items: Array<{ key: string; value: string | number | boolean | null }> = [];

  const pairItems = listFlag(ctx.parsed, 'item');
  for (const pair of pairItems) {
    const eq = pair.indexOf('=');
    if (eq <= 0) {
      throw new Error(`--item 格式应为 key=value，收到：${pair}`);
    }
    const key = pair.slice(0, eq);
    const value = coerceSettingValue(pair.slice(eq + 1));
    items.push({ key, value });
  }

  const key = ctxFlag(ctx, 'key');
  const value = ctxFlag(ctx, 'value');
  if (key !== undefined) {
    if (value === undefined) {
      throw new Error('使用 --key 时必须同时提供 --value');
    }
    items.push({ key, value: coerceSettingValue(value) });
  }

  if (items.length === 0) {
    throw new Error('至少提供一项：--item key=value 或 --key <key> --value <value>');
  }

  const res = await client.api('PUT', '/system/settings', { items });
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    printLine('settings updated:');
    for (const it of asArray(d)) {
      const r = asRecord(it);
      printLine(`  ${s(r.key)}=${s(r.value)}`);
    }
  });
  return 0;
}

async function cmdSettingsDelete(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const keys = listFlag(ctx.parsed, 'key');
  if (keys.length === 0) {
    throw new Error('缺少 --key（可重复指定）');
  }
  const items = keys.map((key) => ({ key, value: null }));
  const res = await client.api('PUT', '/system/settings', { items });
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, () => {
    printLine(`deleted keys: ${keys.join(', ')}`);
  });
  return 0;
}

export const systemCommands: CommandDef[] = [
  {
    id: 'system.health',
    path: ['system', 'health'],
    aliases: [['health'], ['doctor']],
    group: 'system',
    summary: '本地服务健康检查',
    description: '探测 db / vectorDb / 磁盘 / 任务队列，并输出 apiVersion、端口等信息。',
    http: 'GET /internal/health',
    flags: [{ name: 'json', type: 'boolean', desc: '输出完整 JSON' }],
    examples: ['kb system health', 'kb system health --json'],
    run: cmdHealth,
  },
  {
    id: 'system.disk',
    path: ['system', 'disk'],
    group: 'system',
    summary: '磁盘剩余空间与预警状态',
    http: 'GET /api/v1/system/disk',
    flags: [{ name: 'json', type: 'boolean', desc: '输出完整 JSON' }],
    examples: ['kb system disk --json'],
    run: cmdDisk,
  },
  {
    id: 'system.ollama',
    path: ['system', 'ollama'],
    group: 'system',
    summary: 'Ollama 嵌入模型状态',
    description: 'status: running | noModel | notRunning；modelReady 表示 nomic-embed-text 是否就绪。',
    http: 'GET /internal/ollama-status',
    flags: [{ name: 'json', type: 'boolean', desc: '输出完整 JSON' }],
    examples: ['kb system ollama --json'],
    run: cmdOllamaStatus,
  },
  {
    id: 'system.settings.get',
    path: ['system', 'settings', 'get'],
    group: 'system',
    summary: '读取应用设置（敏感项脱敏）',
    http: 'GET /api/v1/system/settings',
    flags: [
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
      { name: 'key', type: 'string', desc: '仅显示指定 key' },
    ],
    examples: ['kb system settings get', 'kb system settings get --key ai.chatModel --json'],
    run: cmdSettingsGet,
  },
  {
    id: 'system.settings.set',
    path: ['system', 'settings', 'set'],
    group: 'system',
    summary: '写入/更新应用设置',
    description: `合法 key 白名单：${SETTINGS_KEYS.join(', ')}。数值型请写数字，布尔写 true/false，删除用 settings delete。`,
    http: 'PUT /api/v1/system/settings',
    flags: [
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
      { name: 'key', type: 'string', desc: '配置项 key（与 --value 成对）' },
      { name: 'value', type: 'string', desc: '配置值：string / number / true / false' },
      {
        name: 'item',
        type: 'string[]',
        repeatable: true,
        desc: 'key=value 形式，可重复；适合外部程序批量写入',
      },
    ],
    examples: [
      'kb system settings set --key ai.chatModel --value qwen2.5:7b',
      'kb system settings set --item ai.baseUrl=http://127.0.0.1:11434/v1 --item ai.timeoutMs=180000 --json',
    ],
    run: cmdSettingsSet,
  },
  {
    id: 'system.settings.delete',
    path: ['system', 'settings', 'delete'],
    group: 'system',
    summary: '删除配置项（传 null，幂等）',
    http: 'PUT /api/v1/system/settings（value=null）',
    flags: [
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
      { name: 'key', type: 'string[]', repeatable: true, required: true, desc: '待删除 key，可重复' },
    ],
    examples: ['kb system settings delete --key ai.apiKey'],
    run: cmdSettingsDelete,
  },
];
