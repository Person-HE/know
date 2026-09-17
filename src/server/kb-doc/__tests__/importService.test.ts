import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { KbTestEnv } from './testEnv';
import type { IImportTaskGateway } from '../../common/index';

/** 导入：预扫描 / 网关缺失降级 / 异步导入执行 / 幂等去重 / ≥2GB 拒绝 */
describe('import service', () => {
  let env: KbTestEnv;
  let common: Awaited<ReturnType<typeof import('../../../common/index')>>;

  beforeAll(async () => {
    const { setupKbEnv } = await import('./testEnv');
    env = await setupKbEnv();
    common = await import('../../common/index');
    await env.kbService.create({ name: 'import-kb' });
  }, 30000);

  afterAll(async () => {
    await env?.close();
  });

  it('网关未注册 → startImport 抛 SYSF002', async () => {
    await expect(env.importService.startImport(1, '/', true)).rejects.toMatchObject({
      code: common.ERROR_CODES.SYSF002,
    });
  });

  it('预扫描统计 + 异步导入执行（真实解析）+ import.completed', async () => {
    const fsPromises = fs.promises;
    const kbRoot = path.join(env.dataDir, 'import-kb');
    await writeFixture(kbRoot, [
      ['plain/one.txt', 'first file content'],
      ['plain/two.md', '# Second'],
      ['nest/deep/three.txt', 'third'],
    ]);

    const pending: Array<() => Promise<void>> = [];
    const gate: IImportTaskGateway = {
      createImportTask: async ({ executor }) => {
        pending.push(() => executor('task-1'));
        return { taskId: 'task-1' };
      },
    };
    common.registerImportTaskGateway(gate);

    const completed: string[] = [];
    const unsub = common.eventBus.subscribe('import.completed', (p) => completed.push(p.taskId));
    try {
      const pre = await env.importService.preScan(1, '/');
      expect(pre.totalFiles).toBe(3);
      expect(pre.duplicated).toBe(0);
      expect(pre.skippedNoPermission).toBe(0);

      const { taskId, preScan } = await env.importService.startImport(1, '/', true);
      expect(taskId).toBe('task-1');
      expect(preScan.totalFiles).toBe(3);
      expect(pending).toHaveLength(1);
      await pending[0]();
    } finally {
      unsub();
    }

    expect(completed).toEqual(['task-1']);
    const listed = await env.docService.listByKb(1, { query: {}, sort: 'filename', page: 1, pageSize: 20, resolved: false });
    expect(listed.total).toBe(3);
    const parsed = await env.docService.listByKb(1, { query: { status: ['indexed'] }, sort: 'filename', page: 1, pageSize: 20, resolved: false });
    expect(parsed.total).toBe(3);
    // a.md? 无；纯文本提取成功
    const one = listed.items.find((d) => d.name === 'one.txt');
    const text = await env.docService.getParsedText(one!.id);
    expect(text).toContain('first file content');
    void fsPromises;
  });

  it('重复导入 → 预扫描 duplicated 计数、执行器跳过', async () => {
    const gate: IImportTaskGateway = {
      createImportTask: async ({ executor }) => {
        await executor('task-2');
        return { taskId: 'task-2' };
      },
    };
    common.registerImportTaskGateway(gate);

    const pre = await env.importService.preScan(1, '/');
    expect(pre.duplicated).toBe(3);

    await env.importService.startImport(1, '/', true);
    const listed = await env.docService.listByKb(1, { query: {}, sort: 'filename', page: 1, pageSize: 20, resolved: false });
    expect(listed.total).toBe(3); // 无新增
  });

  it('≥2GB 文件 → KBB001 拒绝（稀疏文件，不占磁盘）', async () => {
    const bigPath = path.join(env.dataDir, 'import-kb', 'huge.bin');
    const fh = await fs.promises.open(bigPath, 'w');
    await fh.truncate(2 * 1024 * 1024 * 1024 + 1);
    await fh.close();

    const pre = await env.importService.preScan(1, '/');
    expect(pre.oversizeFiles).toBe(1);
    await expect(env.importService.startImport(1, '/', true)).rejects.toMatchObject({
      code: common.ERROR_CODES.KBB001,
    });
    await fs.promises.unlink(bigPath);
  });
});

async function writeFixture(root: string, files: Array<[relPath: string, content: string]>): Promise<void> {
  for (const [rel, content] of files) {
    const abs = path.join(root, ...rel.split('/'));
    await fs.promises.mkdir(path.dirname(abs), { recursive: true });
    await fs.promises.writeFile(abs, content, 'utf8');
  }
}