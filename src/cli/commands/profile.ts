// src/cli/commands/profile.ts
// 用户画像 + 主题册 + 覆盖矩阵。
import fs from 'node:fs';
import path from 'node:path';

import type { CommandDef } from '../types';
import { emit, printLine, asArray, asRecord, s } from '../output';
import {
  ctxFlag,
  ctxBool,
  ctxNum,
  requireString,
  optionalInt,
  queryString,
} from '../helpers';
import { listFlag } from '../args';
import type { ApiClient } from '../http';

const TOPIC_STATUSES = ['open', 'consolidated'] as const;

async function cmdProfileGet(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const res = await client.api('GET', '/profile');
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

async function cmdProfileTagsSet(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  let tags: string[] = [];
  const file = ctxFlag(ctx, 'file');
  if (file !== undefined) {
    const abs = path.resolve(file);
    if (!fs.existsSync(abs)) throw new Error(`文件不存在：${abs}`);
    const raw = fs.readFileSync(abs, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) tags = parsed.map(String);
    else if (parsed && Array.isArray((parsed as { tags?: unknown[] }).tags)) {
      tags = (parsed as { tags: unknown[] }).tags.map(String);
    } else {
      throw new Error('文件应为字符串数组或 {"tags":[...]}');
    }
  } else {
    tags = listFlag(ctx.parsed, 'tag');
    if (tags.length === 0) tags = listFlag(ctx.parsed, 'tags');
  }
  const res = await client.api('PUT', '/profile/tags', { tags });
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(`tags=${JSON.stringify(asRecord(d).tags ?? tags)}`));
  return 0;
}

async function cmdOnboardingStart(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const body: Record<string, unknown> = {};
  const maxRounds = ctxNum(ctx, 'max-rounds');
  if (maxRounds !== undefined) {
    body.maxRounds = optionalInt(maxRounds, 'max-rounds', { min: 1, max: 20 });
  }
  const res = await client.api('POST', '/profile/onboarding/start', body);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

async function cmdOnboardingRound(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const answer = requireString(
    ctxFlag(ctx, 'answer') ?? ctx.positionals.join(' ').trim(),
    '--answer <回答>',
  );
  const res = await client.api('POST', '/profile/onboarding/round', { answer });
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

async function cmdOnboardingFinalize(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const res = await client.api('POST', '/profile/onboarding/finalize', {});
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

async function cmdOnboardingReset(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const res = await client.api('POST', '/profile/onboarding/reset', {});
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

async function cmdProfileCoverage(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const res = await client.api('GET', '/profile/coverage');
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

async function cmdProfileAnswer(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const cogId = requireString(ctxFlag(ctx, 'cog-id') ?? ctx.positionals[0], '--cog-id <id>');
  const answer = requireString(
    ctxFlag(ctx, 'answer') ?? ctx.positionals.slice(1).join(' ').trim(),
    '--answer <回答>',
  );
  const res = await client.api(
    'POST',
    `/profile/cognitions/${encodeURIComponent(cogId)}/answer`,
    { answer },
  );
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

async function cmdTopicList(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const q = queryString({
    page: optionalInt(ctxNum(ctx, 'page'), 'page', { min: 1 }) ?? 1,
    pageSize:
      optionalInt(ctxNum(ctx, 'page-size'), 'page-size', { min: 1, max: 200, default: 20 }) ?? 20,
    status: ctxFlag(ctx, 'status'),
  });
  const res = await client.api('GET', `/profile/topics${q}`);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const rec = asRecord(d);
    const rows = asArray(rec.items ?? d);
    printLine('topicId\ttitle\tstatus\titemCount');
    for (const it of rows) {
      const r = asRecord(it);
      printLine(`${s(r.id)}\t${s(r.title)}\t${s(r.status)}\t${s(r.itemCount ?? r.count)}`);
    }
  });
  return 0;
}

async function cmdTopicCreate(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const title = requireString(
    ctx.positionals.join(' ').trim() || ctxFlag(ctx, 'title'),
    'kb topic create <标题>',
  );
  const res = await client.api('POST', '/profile/topics', { title });
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(`topicId=${s(r.id)} title=${s(r.title)}`);
  });
  return 0;
}

async function cmdTopicMerge(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const topicId = requireString(
    ctx.positionals[0] ?? ctxFlag(ctx, 'topic-id'),
    'kb topic merge <topicId> --cog-ids a,b',
  );
  const cogIds = listFlag(ctx.parsed, 'cog-ids');
  if (cogIds.length === 0) throw new Error('缺少 --cog-ids id1,id2,...');
  const res = await client.api(
    'POST',
    `/profile/topics/${encodeURIComponent(topicId)}/merge`,
    { cogIds },
  );
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => printLine(JSON.stringify(asRecord(d), null, 2)));
  return 0;
}

export const profileCommands: CommandDef[] = [
  {
    id: 'profile.get',
    path: ['profile', 'get'],
    group: 'profile',
    summary: '读取用户画像',
    http: 'GET /api/v1/profile',
    flags: [{ name: 'json', type: 'boolean', desc: '输出完整 JSON' }],
    examples: ['kb profile get --json'],
    run: cmdProfileGet,
  },
  {
    id: 'profile.tags.set',
    path: ['profile', 'tags', 'set'],
    group: 'profile',
    summary: '覆盖式更新画像标签',
    http: 'PUT /api/v1/profile/tags',
    flags: [
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
      { name: 'tag', type: 'string[]', repeatable: true, desc: '标签，可重复' },
      { name: 'tags', type: 'string', desc: '逗号分隔标签' },
      { name: 'file', type: 'string', desc: 'JSON 文件：["a","b"] 或 {"tags":["a"]}' },
    ],
    examples: ['kb profile tags set --tags "LLM,RAG,本地部署" --json'],
    run: cmdProfileTagsSet,
  },
  {
    id: 'profile.onboarding.start',
    path: ['profile', 'onboarding', 'start'],
    group: 'profile',
    summary: '开始画像初始化对话',
    http: 'POST /api/v1/profile/onboarding/start',
    flags: [
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
      { name: 'max-rounds', type: 'number', desc: '最大轮数 1-20（默认走系统设置）' },
    ],
    examples: ['kb profile onboarding start --max-rounds 8 --json'],
    run: cmdOnboardingStart,
  },
  {
    id: 'profile.onboarding.round',
    path: ['profile', 'onboarding', 'round'],
    group: 'profile',
    summary: '提交一轮画像对话回答',
    http: 'POST /api/v1/profile/onboarding/round',
    positionals: [{ name: 'answer', desc: '回答文本（也可用 --answer）' }],
    flags: [
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
      { name: 'answer', type: 'string', desc: '回答内容 <=2000 字' },
    ],
    examples: ['kb profile onboarding round --answer "我主要做本地知识管理" --json'],
    run: cmdOnboardingRound,
  },
  {
    id: 'profile.onboarding.finalize',
    path: ['profile', 'onboarding', 'finalize'],
    group: 'profile',
    summary: '结束初始化并固化画像',
    http: 'POST /api/v1/profile/onboarding/finalize',
    flags: [{ name: 'json', type: 'boolean', desc: '输出完整 JSON' }],
    examples: ['kb profile onboarding finalize --json'],
    run: cmdOnboardingFinalize,
  },
  {
    id: 'profile.onboarding.reset',
    path: ['profile', 'onboarding', 'reset'],
    group: 'profile',
    summary: '重置画像初始化状态',
    http: 'POST /api/v1/profile/onboarding/reset',
    flags: [{ name: 'json', type: 'boolean', desc: '输出完整 JSON' }],
    examples: ['kb profile onboarding reset --json'],
    run: cmdOnboardingReset,
  },
  {
    id: 'profile.coverage',
    path: ['profile', 'coverage'],
    group: 'profile',
    summary: '个人认知覆盖矩阵',
    http: 'GET /api/v1/profile/coverage',
    flags: [{ name: 'json', type: 'boolean', desc: '输出完整 JSON' }],
    examples: ['kb profile coverage --json'],
    run: cmdProfileCoverage,
  },
  {
    id: 'profile.answer',
    path: ['profile', 'answer'],
    group: 'profile',
    summary: '回答画像相关认知追问',
    http: 'POST /api/v1/profile/cognitions/:cogId/answer',
    flags: [
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
      { name: 'cog-id', type: 'string', required: true, desc: '认知碎片 id' },
      { name: 'answer', type: 'string', desc: '回答内容' },
    ],
    examples: ['kb profile answer --cog-id COG1 --answer "更关注可落地的本地方案" --json'],
    run: cmdProfileAnswer,
  },
  {
    id: 'topic.list',
    path: ['topic', 'list'],
    group: 'profile',
    summary: '主题册列表',
    http: 'GET /api/v1/profile/topics',
    flags: [
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
      { name: 'status', type: 'string', enum: [...TOPIC_STATUSES], desc: '主题状态' },
      { name: 'page', type: 'number', default: '1', desc: '页码' },
      { name: 'page-size', type: 'number', default: '20', desc: '每页条数' },
    ],
    examples: ['kb topic list --status open --json'],
    run: cmdTopicList,
  },
  {
    id: 'topic.create',
    path: ['topic', 'create'],
    group: 'profile',
    summary: '新建主题册',
    http: 'POST /api/v1/profile/topics',
    positionals: [{ name: 'title', required: true, desc: '主题名 <=120 字' }],
    flags: [
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
      { name: 'title', type: 'string', desc: '主题名（与位置参数等价）' },
    ],
    examples: ['kb topic create "本地 RAG 实践" --json'],
    run: cmdTopicCreate,
  },
  {
    id: 'topic.merge',
    path: ['topic', 'merge'],
    group: 'profile',
    summary: '把认知碎片归并进主题册',
    http: 'POST /api/v1/profile/topics/:topicId/merge',
    positionals: [{ name: 'topicId', required: true, desc: '主题册 id' }],
    flags: [
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
      { name: 'cog-ids', type: 'string[]', required: true, desc: '认知 id 列表，逗号分隔或重复' },
      { name: 'topic-id', type: 'string', desc: '主题册 id（与位置参数等价）' },
    ],
    examples: ['kb topic merge TOPIC1 --cog-ids COG1,COG2 --json'],
    run: cmdTopicMerge,
  },
];
