import { describe, expect, it } from 'vitest';
import { ALL_COMMANDS, findCommand, serializeCatalog, listGroups } from './commands';
import { formatCommandHelp, formatRootHelp, formatCommandsList } from './help';

/** 服务端关键路由 → 期望覆盖到的 CLI 命令 id（全功能契约） */
const ROUTE_COVERAGE: Array<{ route: string; commandId: string }> = [
  { route: 'GET /internal/health', commandId: 'system.health' },
  { route: 'GET /api/v1/system/disk', commandId: 'system.disk' },
  { route: 'GET /api/v1/system/settings', commandId: 'system.settings.get' },
  { route: 'PUT /api/v1/system/settings', commandId: 'system.settings.set' },
  { route: 'GET /internal/ollama-status', commandId: 'system.ollama' },
  { route: 'POST /api/v1/knowledge-bases', commandId: 'kb.create' },
  { route: 'GET /api/v1/knowledge-bases', commandId: 'kb.list' },
  { route: 'GET /api/v1/knowledge-bases/:kbId', commandId: 'kb.get' },
  { route: 'PUT /api/v1/knowledge-bases/:kbId', commandId: 'kb.update' },
  { route: 'DELETE /api/v1/knowledge-bases/:kbId', commandId: 'kb.remove' },
  { route: 'PUT /api/v1/knowledge-bases/:kbId/readonly', commandId: 'kb.readonly' },
  { route: 'GET /api/v1/knowledge-bases/:kbId/documents', commandId: 'doc.list' },
  { route: 'GET /api/v1/knowledge-bases/:kbId/tree', commandId: 'doc.tree' },
  { route: 'POST /api/v1/knowledge-bases/:kbId/scan', commandId: 'doc.scan' },
  { route: 'POST /api/v1/knowledge-bases/:kbId/documents', commandId: 'doc.create' },
  { route: 'GET /api/v1/documents/:docId', commandId: 'doc.get' },
  { route: 'DELETE /api/v1/documents/:docId', commandId: 'doc.delete' },
  { route: 'GET /api/v1/documents/:docId/preview', commandId: 'doc.preview' },
  { route: 'GET /api/v1/documents/:docId/content', commandId: 'doc.read' },
  { route: 'PUT /api/v1/documents/:docId/content', commandId: 'doc.write' },
  { route: 'POST /api/v1/knowledge-bases/:kbId/imports', commandId: 'doc.import' },
  { route: 'POST /api/v1/knowledge-bases/:kbId/distill', commandId: 'doc.distill' },
  { route: 'POST /api/v1/knowledge-bases/:kbId/reindex', commandId: 'doc.reindex' },
  { route: 'POST /api/v1/knowledge-bases/:kbId/ask', commandId: 'ai.ask' },
  { route: 'POST /api/v1/knowledge-bases/:kbId/chat/sessions', commandId: 'ai.chat.session.create' },
  { route: 'GET /api/v1/knowledge-bases/:kbId/chat/sessions', commandId: 'ai.chat.session.list' },
  { route: 'GET /api/v1/knowledge-bases/:kbId/chat/sessions/:sessionId/messages', commandId: 'ai.chat.history' },
  { route: 'POST /api/v1/ai/cost-estimate', commandId: 'ai.cost-estimate' },
  { route: 'POST /api/v1/knowledge-bases/:kbId/graph', commandId: 'graph.generate' },
  { route: 'GET /api/v1/knowledge-bases/:kbId/graph', commandId: 'graph.data' },
  { route: 'GET /api/v1/knowledge-bases/:kbId/graph/export', commandId: 'graph.export' },
  { route: 'PATCH /api/v1/knowledge-bases/:kbId/graph/edges', commandId: 'graph.edge.add' },
  { route: 'DELETE /api/v1/knowledge-bases/:kbId/graph/edges/:edgeId', commandId: 'graph.edge.delete' },
  { route: 'GET /api/v1/tasks', commandId: 'task.list' },
  { route: 'GET /api/v1/tasks/:taskId', commandId: 'task.get' },
  { route: 'GET /api/v1/tasks/progress/:taskId', commandId: 'task.progress' },
  { route: 'POST /api/v1/tasks/:taskId/pause', commandId: 'task.pause' },
  { route: 'POST /api/v1/tasks/:taskId/resume', commandId: 'task.resume' },
  { route: 'POST /api/v1/tasks/:taskId/cancel', commandId: 'task.cancel' },
  { route: 'POST /api/v1/drafts', commandId: 'draft.create' },
  { route: 'GET /api/v1/drafts', commandId: 'draft.list' },
  { route: 'GET /api/v1/drafts/pending-count', commandId: 'draft.pending-count' },
  { route: 'GET /api/v1/drafts/:draftId', commandId: 'draft.get' },
  { route: 'POST /api/v1/drafts/:draftId/confirm', commandId: 'draft.confirm' },
  { route: 'POST /api/v1/drafts/:draftId/reject', commandId: 'draft.reject' },
  { route: 'GET /api/v1/drafts/:draftId/diff', commandId: 'draft.diff' },
  { route: 'GET /api/v1/drafts/:draftId/diff/:hunkIndex/inline', commandId: 'draft.inline' },
  { route: 'GET /api/v1/profile', commandId: 'profile.get' },
  { route: 'PUT /api/v1/profile/tags', commandId: 'profile.tags.set' },
  { route: 'POST /api/v1/profile/onboarding/start', commandId: 'profile.onboarding.start' },
  { route: 'POST /api/v1/profile/onboarding/round', commandId: 'profile.onboarding.round' },
  { route: 'POST /api/v1/profile/onboarding/finalize', commandId: 'profile.onboarding.finalize' },
  { route: 'POST /api/v1/profile/onboarding/reset', commandId: 'profile.onboarding.reset' },
  { route: 'POST /api/v1/profile/cognitions/:cogId/answer', commandId: 'profile.answer' },
  { route: 'GET /api/v1/profile/coverage', commandId: 'profile.coverage' },
  { route: 'GET /api/v1/profile/topics', commandId: 'topic.list' },
  { route: 'POST /api/v1/profile/topics', commandId: 'topic.create' },
  { route: 'POST /api/v1/profile/topics/:topicId/merge', commandId: 'topic.merge' },
  { route: 'POST /api/v1/cognitions', commandId: 'cog.create' },
  { route: 'GET /api/v1/cognitions', commandId: 'cog.list' },
  { route: 'DELETE /api/v1/cognitions/:cogId', commandId: 'cog.delete' },
  { route: 'POST /api/v1/cognitions/capture', commandId: 'cog.capture' },
  { route: 'POST /api/v1/cognitions/refine', commandId: 'cog.refine' },
  { route: 'POST /api/v1/cognitions/draft/:cogId', commandId: 'cog.draft' },
  { route: 'POST /api/v1/cognitions/draft/:cogId/confirm', commandId: 'cog.confirm' },
  { route: 'POST /api/v1/cognitions/draft/:cogId/reject', commandId: 'cog.reject' },
  { route: 'POST /api/v1/cognitions/cluster', commandId: 'cog.cluster' },
  { route: 'POST /api/v1/personal-distill/scan', commandId: 'personal.scan' },
  { route: 'POST /api/v1/personal-distill/distill', commandId: 'personal.distill' },
  { route: 'POST /api/v1/personal-distill/import', commandId: 'personal.import' },
];

describe('cli command catalog', () => {
  it('覆盖服务端全部业务路由', () => {
    const ids = new Set(ALL_COMMANDS.map((c) => c.id));
    const missing = ROUTE_COVERAGE.filter((r) => !ids.has(r.commandId)).map((r) => r.commandId);
    expect(missing).toEqual([]);
  });

  it('每条命令都有 summary 与可执行 run', () => {
    for (const c of ALL_COMMANDS) {
      expect(c.summary.length).toBeGreaterThan(0);
      expect(typeof c.run).toBe('function');
      expect(c.path.length).toBeGreaterThan(0);
    }
  });

  it('参数均有说明；有 enum 的 flag 合法值非空', () => {
    for (const c of ALL_COMMANDS) {
      for (const f of c.flags ?? []) {
        expect(f.desc.length).toBeGreaterThan(0);
        if (f.enum) expect(f.enum.length).toBeGreaterThan(0);
      }
      for (const p of c.positionals ?? []) {
        expect(p.desc.length).toBeGreaterThan(0);
      }
    }
  });

  it('命令 id 唯一', () => {
    const ids = ALL_COMMANDS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('findCommand 解析主路径与别名', () => {
    expect(findCommand(['doc', 'list', '--json'])?.def.id).toBe('doc.list');
    expect(findCommand(['query', 'hello'])?.def.id).toBe('ai.ask');
    expect(findCommand(['tree'])?.def.id).toBe('doc.tree');
    expect(findCommand(['health'])?.def.id).toBe('system.health');
    expect(findCommand(['kb', 'create', 'x'])?.def.id).toBe('kb.create');
    expect(findCommand(['graph', 'generate'])?.def.id).toBe('graph.generate');
  });

  it('serializeCatalog 可被外部程序消费', () => {
    const cat = serializeCatalog() as Array<Record<string, unknown>>;
    expect(cat.length).toBe(ALL_COMMANDS.length);
    expect(cat[0]).toHaveProperty('id');
    expect(cat[0]).toHaveProperty('flags');
  });

  it('帮助文本包含参数说明与 HTTP 映射', () => {
    const def = ALL_COMMANDS.find((c) => c.id === 'doc.list');
    expect(def).toBeTruthy();
    const text = formatCommandHelp(def!);
    expect(text).toContain('--kb-name');
    expect(text).toContain('HTTP：');
    const root = formatRootHelp();
    expect(root).toContain('kb commands --json');
    const json = formatCommandsList(true);
    const parsed = JSON.parse(json) as { commands: unknown[] };
    expect(parsed.commands.length).toBe(ALL_COMMANDS.length);
  });

  it('分组非空', () => {
    expect(listGroups().length).toBeGreaterThan(5);
  });
});
