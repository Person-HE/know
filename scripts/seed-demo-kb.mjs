// 一次性脚本：为 DemoKB(kb_id=2) 灌入真实文档数据，供端到端浏览器测试
// 直接写入 knowledge.db，id 计算公式与后端 kbHashUtils.generateId 一致
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const APPDATA = process.env.APPDATA || process.env.LOCALAPPDATA || process.env.HOME;
const DB = path.join(APPDATA, 'KnowledgeBase', 'knowledge.db');
const KB_ROOT = path.join(APPDATA, 'KnowledgeBase', 'DemoKB');
const KB_ID = 2;

function genId(kbId, relPath) {
  return 'd_' + createHash('sha256').update(`${kbId}/${relPath}`).digest('hex').slice(0, 40);
}

const docs = [
  { rel: '欢迎.md', ext: 'md', docType: 'file', title: '欢迎使用 KB 知识库', body: '# 欢迎使用 KB 知识库\n\n这是一个用于端到端测试的 Markdown 文档。\n\n## 第一节 概述\nKB 工具支持对本地文档进行解析、蒸馏与图谱化。\n\n## 第二节 功能\n- 文件树浏览\n- 预览分发\n- 智能蒸馏\n- 知识图谱\n\n> 引用示例：知识库的价值在于把零散文档变成可检索的结构。' },
  { rel: 'readme.txt', ext: 'txt', docType: 'file', title: 'readme', body: 'KB 本地知识库工具 - 端到端测试说明\n\n本文件为纯文本格式，用于验证 TextPreview 组件。\n第二行内容用于测试选中文本与引用功能。' },
  { rel: 'notes/笔记.md', ext: 'md', docType: 'file', title: '学习笔记', body: '# 学习笔记\n\n## 关于 Agent\nAgent 是能自主调用工具完成目标的系统。\n\n## 关于 RAG\n检索增强生成结合向量检索与大模型。' },
  { rel: 'notes/reference.txt', ext: 'txt', docType: 'file', title: 'reference', body: '参考素材：2026 年 AI 工程化趋势\n- 多智能体协作\n- 可靠性工程\n- 本地优先架构' },
  { rel: 'data/会议记录.md', ext: 'md', docType: 'file', title: '项目会议纪要', body: '# 项目会议纪要\n\n参会：阿维、测试\n议题：KB 工具端到端验收\n\n结论：覆盖 workspace / graph / chat / draft / profile 全部交互。' },
];

const db = new Database(DB);
db.pragma('foreign_keys = OFF');
const now = new Date().toISOString();

const stmt = db.prepare(`
  INSERT OR REPLACE INTO document
    (id, kb_id, rel_path, name, ext, doc_type, size_bytes, mtime_ms, sha256, status, parsed_text, page_count, duration_ms, width, height, metadata, parse_error_code, indexed_at, created_at, updated_at)
  VALUES
    (@id, @kbId, @rel, @name, @ext, @docType, @size, @mtime, NULL, 'indexed', @parsed, NULL, NULL, NULL, NULL, '{}', NULL, @indexed, @created, @updated)
`);

const insertMany = db.transaction((rows) => {
  for (const r of rows) stmt.run(r);
});

const rows = docs.map((d) => {
  const abs = path.join(KB_ROOT, d.rel);
  let size = d.body.length;
  let mtime = Date.now();
  try {
    const st = statSync(abs);
    size = st.size;
    mtime = st.mtimeMs;
  } catch { /* 文件已在磁盘存在，失败则用 body 长度 */ }
  return {
    id: genId(KB_ID, d.rel),
    kbId: KB_ID,
    rel: d.rel,
    name: d.rel.split('/').pop(),
    ext: d.ext,
    docType: d.docType,
    size,
    mtime,
    parsed: d.body,
    indexed: now,
    created: now,
    updated: now,
  };
});

insertMany(rows);
console.log(`Seeded ${rows.length} documents into kb_id=${KB_ID}`);
for (const r of rows) console.log(`  ${r.rel} -> ${r.id}`);
db.close();
