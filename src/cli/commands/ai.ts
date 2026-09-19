// src/cli/commands/ai.ts
// RAG 问答、聊天会话、成本估算。
import type { CommandDef } from '../types';
import { emit, printLine, asArray, asRecord, s } from '../output';
import {
  ctxFlag,
  ctxBool,
  ctxNum,
  requireKbId,
  requireString,
  optionalInt,
  optionalFloat,
  readTextFromFileOrFlag,
  queryString,
} from '../helpers';
import type { ApiClient } from '../http';

const kbFlags = [
  { name: 'kb-name', type: 'string' as const, desc: '知识库名称' },
  { name: 'kb-id', type: 'string' as const, desc: '知识库 id' },
  { name: 'json', type: 'boolean' as const, desc: '输出完整 JSON' },
];

async function cmdAsk(client: ApiClient, ctx: Parameters<CommandDef['run']>[1]): Promise<number> {
  const question = requireString(
    ctx.positionals.join(' ').trim(),
    'kb ask "<问题>" --kb-name <库名>',
  );
  const kbId = await requireKbId(client, ctx);
  const body: Record<string, unknown> = { query: question };
  const topK = optionalInt(ctxNum(ctx, 'top-k'), 'top-k', { min: 1, max: 50, default: 5 });
  if (topK !== undefined) body.topK = topK;
  const temperature = optionalFloat(ctxNum(ctx, 'temperature'), 'temperature', {
    min: 0,
    max: 2,
    default: 0.7,
  });
  if (temperature !== undefined) body.temperature = temperature;
  const maxTokens = ctxNum(ctx, 'max-tokens');
  if (maxTokens !== undefined) {
    body.maxTokens = optionalInt(maxTokens, 'max-tokens', { min: 1, max: 16384 });
  }
  const sessionId = ctxFlag(ctx, 'session-id');
  if (sessionId !== undefined) body.sessionId = sessionId;

  const res = await client.api('POST', `/knowledge-bases/${kbId}/ask`, body);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(s(r.answer));
    const refs = (r.citations ?? r.refs ?? r.sources) as unknown;
    if (Array.isArray(refs) && refs.length) {
      printLine('');
      printLine('引用：');
      refs.forEach((item, i) => printLine(`  [${i + 1}] ${JSON.stringify(item)}`));
    }
  });
  return 0;
}

async function cmdChatSessionCreate(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const res = await client.api('POST', `/knowledge-bases/${kbId}/chat/sessions`, {});
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    printLine(`sessionId=${s(asRecord(d).sessionId)}`);
  });
  return 0;
}

async function cmdChatSessionList(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const q = queryString({
    page: ctxFlag(ctx, 'page') ?? 1,
    pageSize: ctxFlag(ctx, 'page-size') ?? 20,
  });
  const res = await client.api('GET', `/knowledge-bases/${kbId}/chat/sessions${q}`);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const rows = asArray(d);
    printLine('sessionId\tupdatedAt\tmessageCount');
    for (const it of rows) {
      const r = asRecord(it);
      printLine(`${s(r.sessionId)}\t${s(r.updatedAt)}\t${s(r.messageCount ?? r.total)}`);
    }
  });
  return 0;
}

async function cmdChatSessionClear(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const sessionId = requireString(ctxFlag(ctx, 'session-id'), '--session-id <id>');
  const res = await client.api('POST', `/knowledge-bases/${kbId}/chat/sessions`, {
    sessionId,
    action: 'clear',
  });
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, () => printLine(`cleared sessionId=${sessionId}`));
  return 0;
}

async function cmdChatHistory(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const kbId = await requireKbId(client, ctx);
  const sessionId = requireString(ctxFlag(ctx, 'session-id'), '--session-id <id>');
  const q = queryString({
    limit: ctxFlag(ctx, 'limit'),
    offset: ctxFlag(ctx, 'offset'),
  });
  const res = await client.api(
    'GET',
    `/knowledge-bases/${kbId}/chat/sessions/${encodeURIComponent(sessionId)}/messages${q}`,
  );
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const rows = asArray(d);
    for (const it of rows) {
      const r = asRecord(it);
      printLine(`[${s(r.role)}] ${s(r.content)}`);
    }
  });
  return 0;
}

async function cmdCostEstimate(
  client: ApiClient,
  ctx: Parameters<CommandDef['run']>[1],
): Promise<number> {
  const text = readTextFromFileOrFlag(ctx, { fileFlag: 'file', contentFlag: 'text' });
  const taskType = requireString(ctxFlag(ctx, 'task-type'), '--task-type distill|chat|embed');
  if (!['distill', 'chat', 'embed'].includes(taskType)) {
    throw new Error('--task-type 仅支持 distill | chat | embed');
  }
  const body: Record<string, unknown> = { text, taskType };
  const model = ctxFlag(ctx, 'model');
  if (model !== undefined) body.model = model;
  const res = await client.api('POST', '/ai/cost-estimate', body);
  const asJson = ctxBool(ctx, 'json');
  emit(res.data, asJson, (d) => {
    const r = asRecord(d);
    printLine(
      `promptTokens=${s(r.estimatedPromptTokens)} completionTokens=${s(r.estimatedCompletionTokens)} totalTokens=${s(r.estimatedTotalTokens)} model=${s(r.model)}`,
    );
  });
  return 0;
}

export const aiCommands: CommandDef[] = [
  {
    id: 'ai.ask',
    path: ['ask'],
    aliases: [['query']],
    group: 'ai',
    summary: '在知识库内提问（向量检索 + LLM 作答）',
    description: '传 --session-id 时服务端会结合历史做查询改写；不传则新建临时会话。',
    http: 'POST /api/v1/knowledge-bases/:kbId/ask',
    positionals: [{ name: 'question', required: true, desc: '问题文本' }],
    flags: [
      ...kbFlags,
      { name: 'top-k', type: 'number', default: '5', desc: '引用条数 1-50' },
      { name: 'temperature', type: 'number', default: '0.7', desc: '采样温度 0-2' },
      { name: 'max-tokens', type: 'number', desc: '最大生成 token 1-16384' },
      { name: 'session-id', type: 'string', desc: '既有会话 id（可选）' },
    ],
    examples: [
      'kb ask "这篇论文的核心贡献是什么" --kb-name 论文库 --top-k 8',
      'kb query "对比 A 与 B" --kb-name 论文库 --json',
    ],
    run: cmdAsk,
  },
  {
    id: 'ai.chat.session.create',
    path: ['chat', 'session', 'create'],
    group: 'ai',
    summary: '新建聊天会话',
    http: 'POST /api/v1/knowledge-bases/:kbId/chat/sessions',
    flags: kbFlags,
    examples: ['kb chat session create --kb-name 论文库 --json'],
    run: cmdChatSessionCreate,
  },
  {
    id: 'ai.chat.session.list',
    path: ['chat', 'session', 'list'],
    group: 'ai',
    summary: '列出聊天会话摘要',
    http: 'GET /api/v1/knowledge-bases/:kbId/chat/sessions',
    flags: [
      ...kbFlags,
      { name: 'page', type: 'number', default: '1', desc: '页码' },
      { name: 'page-size', type: 'number', default: '20', desc: '每页条数 1-200' },
    ],
    examples: ['kb chat session list --kb-name 论文库 --json'],
    run: cmdChatSessionList,
  },
  {
    id: 'ai.chat.session.clear',
    path: ['chat', 'session', 'clear'],
    group: 'ai',
    summary: '清除指定会话历史',
    http: 'POST /api/v1/knowledge-bases/:kbId/chat/sessions {action:clear}',
    flags: [
      ...kbFlags,
      { name: 'session-id', type: 'string', required: true, desc: '会话 id' },
    ],
    examples: ['kb chat session clear --kb-name 论文库 --session-id session_123'],
    run: cmdChatSessionClear,
  },
  {
    id: 'ai.chat.history',
    path: ['chat', 'history'],
    group: 'ai',
    summary: '读取会话消息历史',
    http: 'GET /api/v1/knowledge-bases/:kbId/chat/sessions/:sessionId/messages',
    flags: [
      ...kbFlags,
      { name: 'session-id', type: 'string', required: true, desc: '会话 id' },
      { name: 'limit', type: 'number', desc: '返回条数上限' },
      { name: 'offset', type: 'number', desc: '偏移' },
    ],
    examples: ['kb chat history --kb-name 论文库 --session-id session_123 --json'],
    run: cmdChatHistory,
  },
  {
    id: 'ai.cost-estimate',
    path: ['ai', 'cost-estimate'],
    group: 'ai',
    summary: '估算文本在指定任务类型下的 token 成本',
    http: 'POST /api/v1/ai/cost-estimate',
    flags: [
      { name: 'json', type: 'boolean', desc: '输出完整 JSON' },
      { name: 'text', type: 'string', desc: '待估算文本' },
      { name: 'file', type: 'string', desc: '从文件读取文本' },
      {
        name: 'task-type',
        type: 'string',
        required: true,
        enum: ['distill', 'chat', 'embed'],
        desc: '任务类型',
      },
      { name: 'model', type: 'string', desc: '模型名（展示用）' },
    ],
    examples: [
      'kb ai cost-estimate --text "hello world" --task-type chat --json',
      'kb ai cost-estimate --file ./paper.md --task-type distill --model qwen2.5:7b',
    ],
    run: cmdCostEstimate,
  },
];
