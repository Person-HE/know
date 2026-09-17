import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KbTestEnv } from './testEnv';
import { writeFiles } from './testEnv';

/** 知识库生命周期：创建 → 扫描 → 列表/树 → 详情 → 删除 */
describe('kb lifecycle (create/scan/list/tree/detail/delete)', () => {
  let env: KbTestEnv;

  beforeAll(async () => {
    const { setupKbEnv } = await import('./testEnv');
    env = await setupKbEnv();
    await env.kbService.create({ name: 'scan-kb', description: '测试库' });
  }, 30000);

  afterAll(async () => {
    await env?.close();
  });

  it('创建后目录与 kb.json 存在（应用托管语义）', async () => {
    const { kbService, dataDir } = env;
    const list = await kbService.list();
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe('scan-kb');
    expect(list[0].docCount).toBe(0);
    const kbJson = JSON.parse(await import('node:fs/promises').then((f) => f.readFile(`${dataDir}/scan-kb/kb.json`, 'utf8')));
    expect(kbJson.version).toMatch(/^\d{4}\.\d{2}$/);
  });

  it('重名创建 → KBB008', async () => {
    await expect(env.kbService.create({ name: 'scan-kb' })).rejects.toMatchObject({ code: 'KBB008' });
  });

  it('写 3 文件后扫描：文件入库、目录行、doc_count 正确', async () => {
    const { docService } = env;
    await writeFiles(env.dataDir, [
      ['scan-kb/a.md', '# A'],
      ['scan-kb/notes/b.pdf', 'binary-pdf'],
      ['scan-kb/notes/c.txt', 'hello world'],
    ]);
    const r = await docService.scan(1, '/');
    expect(r.files).toBe(3);
    expect(r.dirs).toBe(1);
    expect(r.added).toBe(4);

    const listed = await docService.listByKb(1, {
      query: {},
      sort: 'filename',
      page: 1,
      pageSize: 20,
      resolved: false,
    });
    expect(listed.total).toBe(3); // 仅文件行
    expect(listed.items.map((d) => d.relPath).sort()).toEqual(['a.md', 'notes/b.pdf', 'notes/c.txt']);

    const tree = await docService.getFileTree(1);
    expect(tree.map((n) => n.name).sort()).toEqual(['a.md', 'notes']); // 根级文件 + 目录
    const sub = tree.find((n) => n.name === 'notes');
    expect(sub?.type).toBe('dir');
    expect(sub?.children?.map((c) => c.name).sort()).toEqual(['b.pdf', 'c.txt']);
    expect(sub?.fileSize).toBeGreaterThan(0);

    const kbs = await env.kbService.list();
    expect(kbs[0].docCount).toBe(3); // docCount = 仅文件行数
  });

  it('二次扫描全部 unchanged（mtime+size 指纹命中）', async () => {
    const r = await env.docService.scan(1, '/');
    expect(r.unchanged).toBe(4);
    expect(r.added).toBe(0);
  });

  it('删除文件：磁盘 + DB 同步移除，事件发布', async () => {
    const { docService, kbService } = env;
    const events: Array<{ docId: string }> = [];
    const common = await import('../../common/index');
    const unsub = common.eventBus.subscribe('document.deleted', (p) => events.push({ docId: p.docId }));
    const listed = await docService.listByKb(1, { query: { title: 'c.txt' }, sort: 'filename', page: 1, pageSize: 20, resolved: false });
    const target = listed.items.find((d) => d.name === 'c.txt');
    expect(target).toBeDefined();
    await docService.deleteDocument(target!.id);
    unsub();

    const after = await docService.listByKb(1, { query: {}, sort: 'filename', page: 1, pageSize: 20, resolved: false });
    expect(after.total).toBe(2);
    expect(events).toHaveLength(1);
    expect(events[0].docId).toBe(target!.id);
    const kbs = await kbService.list();
    expect(kbs[0].docCount).toBe(2); // a.md + notes/b.pdf
  });

  it('解析状态与筛选：pending 文件可被列表过滤', async () => {
    const { docService } = env;
    const pending = await docService.listByKb(1, {
      query: { status: ['pending'] },
      sort: 'filename',
      page: 1,
      pageSize: 20,
      resolved: false,
    });
    expect(pending.total).toBe(2); // a.md + notes/b.pdf 尚未解析
    const ext = await docService.listByKb(1, {
      query: { ext: ['md'] },
      sort: 'filename',
      page: 1,
      pageSize: 20,
      resolved: false,
    });
    expect(ext.total).toBe(1);
    expect(ext.items[0].ext).toBe('md');
  });

  it('upsertMeta + getDetail：resolved 标题/摘要/关键词/标签', async () => {
    const { docService } = env;
    const listed = await docService.listByKb(1, { query: { title: 'a.md' }, sort: 'filename', page: 1, pageSize: 20, resolved: false });
    const docId = listed.items[0].id;
    await docService.upsertMeta(docId, 'title', 'A 文档');
    await docService.upsertMeta(docId, 'summary', '摘要内容');
    await docService.upsertMeta(docId, 'keywords', ['kb', '测试']);
    await docService.upsertMeta(docId, 'tag', ['工作'], { scope: 'user' });

    const detail = await docService.getDetail(docId);
    expect(detail.title).toBe('A 文档');
    expect(detail.summary).toBe('摘要内容');
    expect(detail.keywords).toEqual(['kb', '测试']);
    expect(detail.tags).toEqual(['工作']);

    const listed2 = await docService.listByKb(1, { query: { tag: '工作' }, sort: 'filename', page: 1, pageSize: 20, resolved: true });
    expect(listed2.total).toBe(1);
  });
});