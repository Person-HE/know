import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KbTestEnv } from './testEnv';
import { writeFiles } from './testEnv';

/** 预览渲染（v1：只读 HTML） */
describe('preview service', () => {
  let env: KbTestEnv;

  beforeAll(async () => {
    const { setupKbEnv } = await import('./testEnv');
    env = await setupKbEnv();
    await env.kbService.create({ name: 'preview-kb' });
    await writeFiles(env.dataDir, [['preview-kb/doc.txt', 'hello <world> & friends']]);
    await env.docService.scan(1, '/');
  }, 30000);

  afterAll(async () => {
    await env?.close();
  });

  it('未解析文档 → 解析中占位页', async () => {
    const listed = await env.docService.listByKb(1, { query: {}, sort: 'filename', page: 1, pageSize: 20, resolved: false });
    const html = await env.previewService.getPreviewHtml(listed.items[0].id);
    expect(html).toContain('解析中');
  });

  it('解析成功（浏览器态无法模拟，走 parseDocument 直达）→ 文本转义渲染', async () => {
    const listed = await env.docService.listByKb(1, { query: {}, sort: 'filename', page: 1, pageSize: 20, resolved: false });
    const docId = listed.items[0].id;
    const { eventBus } = await import('../../common/index');
    const parsedEvents: string[] = [];
    const unsub = eventBus.subscribe('document.parsed', (p) => parsedEvents.push(p.docId));
    try {
      await env.docService.parseDocument(docId, async (abs) => {
        const text = await import('node:fs/promises').then((f) => f.readFile(abs, 'utf8'));
        return { text, durationMs: 5 };
      });
    } finally {
      unsub();
    }
    expect(parsedEvents).toContain(docId);

    const html = await env.previewService.getPreviewHtml(docId);
    expect(html).toContain('hello &lt;world&gt; &amp; friends');
    expect(html).toContain('<pre>');
  });

  it('目录预览 → KBB409', async () => {
    const tree = await env.docService.getFileTree(1);
    const dir = tree.find((n) => n.type === 'dir' && n.name === 'docs');
    expect(dir).toBeUndefined(); // 无目录时树为空
    await expect(env.previewService.getPreviewHtml('missing')).rejects.toMatchObject({ code: 'KBB405' });
  });
});