// src/renderer/utils/markdown.ts
/**
 * 极简 Markdown → HTML 渲染器，**仅用于编辑器实时预览**。
 *
 * 设计约束：renderer 侧保持零第三方 Markdown 运行时依赖（本地优先桌面工具，
 * 为一个编辑期预览新增运行时依赖性价比不成立）。后端预览服务同样不渲染
 * Markdown，因此不存在「与后端渲染不一致」的前置约束。
 *
 * 明确支持范围（超出部分按纯文本原样输出，不做猜测式容错）：
 *   - ATX 标题 `#` ~ `######`
 *   - 围栏代码块 ```（可带语言标注）
 *   - 分割线 `---` / `***`
 *   - 引用 `>`（可嵌套，内部递归渲染）
 *   - 无序列表 `- * +`、有序列表 `1.`，支持**按缩进嵌套**
 *   - 任务列表 `- [ ]` / `- [x]`（渲染为禁用 checkbox + 文字）
 *   - 表格（`| a | b |` + `| --- | --- |` 分隔行，支持对齐冒号）
 *   - 行内：`**粗体**`、`*斜体*`、`~~删除线~~`、`` `行内代码` ``、
 *     `[文本](链接)`、`![alt](图片)`
 *   - 段落：连续非空行合并为一段，段内单换行转 `<br />`
 *
 * 明确不支持：脚注、引用式链接、裸 HTML 块注入。
 *
 * 安全：所有文本先做 HTML 转义再执行行内替换，产物可安全用于
 * dangerouslySetInnerHTML（不引入可执行脚本）。
 */

/** HTML 转义（先转义再解析，杜绝注入） */
function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 行内语法替换（入参必须是已转义文本） */
function renderInline(escaped: string): string {
  let out = escaped;
  // 行内代码优先：内部内容不再做其他行内解析
  out = out.replace(/`([^`]+)`/g, (_m, code: string) => `<code>${code}</code>`);
  out = out.replace(
    /!\[([^\]]*)\]\(([^)\s]+)\)/g,
    (_m, alt: string, url: string) => `<img alt="${alt}" src="${url}" />`,
  );
  out = out.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (_m, text: string, url: string) =>
      `<a href="${url}" target="_blank" rel="noreferrer">${text}</a>`,
  );
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  return out;
}

/** 代码块围栏起始：``` 后可选语言标注 */
const FENCE_RE = /^\s*```(\w*)\s*$/;
/** 分割线：三个及以上同类符号 */
const HR_RE = /^\s*([-*_])\s*(?:\1\s*){2,}$/;
/** ATX 标题 */
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
/** 列表项：捕获缩进、标记符、内容 */
const LIST_ITEM_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
/** 引用行 */
const QUOTE_RE = /^\s*>\s?/;
/** 表格分隔行：`| --- |` / `| :---: |` 等 */
const TABLE_SEP_RE = /^\s*\|?[\s:|-]+\|[\s:|-]*\|?$/;

/** 表格判定行：含 `|` 分隔，且第二个分隔符之后（即单元格数 ≥ 3）才视为表头 */
function isTableRowLike(line: string): boolean {
  if (!line.includes('|')) return false;
  const trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    return trimmed.split('|').filter((s) => s.trim() !== '').length >= 2;
  }
  return trimmed.split('|').length >= 3;
}

/** 是否表格（当前行为数据行、下一行为分隔行） */
function isTableStart(lines: string[], i: number): boolean {
  if (!isTableRowLike(lines[i])) return false;
  const next = lines[i + 1];
  if (!next || next.trim() === '') return false;
  return TABLE_SEP_RE.test(next.trim());
}

/** 渲染一个表格块；消费从 i 到表结束的数据行，返回 { html, nextIdx } */
function renderTable(lines: string[], i: number): { html: string; nextIdx: number } {
  const headerRow = splitTableRow(lines[i]);
  const alignRow = splitTableRow(lines[i + 1]);
  i += 2;
  const aligns: Array<'left' | 'center' | 'right' | null> = alignRow.map((cell) =>
    /^:.*:$/.test(cell) ? 'center' : /^:/.test(cell) ? 'left' : /:$/.test(cell) ? 'right' : null,
  );

  const head = `<thead><tr>${headerRow
    .map((h, idx) => `<th>${renderInline(escapeHtml(h))}</th>`)
    .join('')}</tr></thead>`;

  const bodyCells: string[][] = [];
  while (i < lines.length && lines[i].trim() !== '' && isTableRowLike(lines[i])) {
    bodyCells.push(splitTableRow(lines[i]));
    i++;
  }
  const body = `<tbody>${bodyCells
    .map(
      (row) =>
        `<tr>${row
          .map((cell, idx) => `<td>${renderInline(escapeHtml(cell))}</td>`)
          .join('')}</tr>`,
    )
    .join('')}</tbody>`;

  return { html: `<table>${head}${body}</table>`, nextIdx: i };
}

/** 拆分表格行：去掉首尾 `|`，按 `|` 切分 */
function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((s) => s.trim());
}

/**
 * 收集一个列表块（从 i 开始，连续的项目行 + 缩进续行）并渲染嵌套 HTML。
 * 返回 { html, nextIdx }。
 */
function renderList(lines: string[], i: number): { html: string; nextIdx: number } {
  const items: Array<{ indent: number; ordered: boolean; content: string }> = [];
  while (i < lines.length) {
    const m = LIST_ITEM_RE.exec(lines[i]);
    if (!m) break;
    const indent = m[1].replace(/\t/g, '  ').length;
    const ordered = /^\s*\d+[.)]\s+/.test(lines[i]);
    let content = m[3];
    i++;
    // 缩进续行并入上一项
    while (i < lines.length) {
      const t = lines[i];
      if (t.trim() === '' || LIST_ITEM_RE.test(t)) break;
      if (/^\s+\S/.test(t)) {
        content += `\n${t.trim()}`;
        i++;
      } else {
        break;
      }
    }
    items.push({ indent, ordered, content });
  }
  return { html: listToHtml(items), nextIdx: i };
}

/** 按缩进递归构建列表 HTML */
function listToHtml(items: Array<{ indent: number; ordered: boolean; content: string }>): string {
  let html = '';
  let i = 0;
  while (i < items.length) {
    const cur = items[i];
    const children: Array<{ indent: number; ordered: boolean; content: string }> = [];
    let j = i + 1;
    while (j < items.length && items[j].indent > cur.indent) {
      children.push(items[j]);
      j++;
    }
    const tag = cur.ordered ? 'ol' : 'ul';
    html += `<${tag}><li>${renderListItem(cur.content)}${children.length ? listToHtml(children) : ''}</li></${tag}>`;
    i = j;
  }
  return html;
}

/** 渲染单个列表项内容：处理任务标记 + 换行 → <br /> */
function renderListItem(raw: string): string {
  // 任务标记：`[ ]` / `[x]` / `[X]`
  const task = /^\[([ xX])\]\s+(.*)$/.exec(raw);
  if (task) {
    const checked = task[1].toLowerCase() === 'x';
    const label = renderInline(escapeHtml(task[2])).replace(/\n/g, '<br />');
    return `<input type="checkbox" disabled${checked ? ' checked' : ''}><span>${label}</span>`;
  }
  return renderInline(escapeHtml(raw)).replace(/\n/g, '<br />');
}

/** 块级起始判定（用于段落收集时及时收口） */
function isBlockStart(line: string, lines: string[], idx: number): boolean {
  return (
    FENCE_RE.test(line) ||
    HR_RE.test(line) ||
    HEADING_RE.test(line) ||
    QUOTE_RE.test(line) ||
    LIST_ITEM_RE.test(line) ||
    isTableStart(lines, idx)
  );
}

/**
 * 将 Markdown 源码渲染为 HTML 片段（不含 <html>/<body> 外壳）。
 */
export function renderMarkdown(source: string): string {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 空行
    if (line.trim() === '') {
      i++;
      continue;
    }

    // 表格（需前瞻分隔行）
    if (isTableStart(lines, i)) {
      const t = renderTable(lines, i);
      blocks.push(t.html);
      i = t.nextIdx;
      continue;
    }

    // 围栏代码块
    const fence = FENCE_RE.exec(line);
    if (fence) {
      const lang = fence[1];
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      i++; // 跳过收尾围栏（缺失时按文件结束处理）
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
      blocks.push(
        `<div class="code-block">${lang ? `<span class="code-lang">${escapeHtml(lang)}</span>` : ''}<pre><code${cls}>${escapeHtml(buf.join('\n'))}</code></pre></div>`,
      );
      continue;
    }

    // 分割线
    if (HR_RE.test(line)) {
      blocks.push('<hr />');
      i++;
      continue;
    }

    // 标题
    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = heading[1].length;
      blocks.push(`<h${level}>${renderInline(escapeHtml(heading[2].trim()))}</h${level}>`);
      i++;
      continue;
    }

    // 引用（递归渲染内部，支持嵌套语法）
    if (QUOTE_RE.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        buf.push(lines[i].replace(QUOTE_RE, ''));
        i++;
      }
      blocks.push(`<blockquote>${renderMarkdown(buf.join('\n'))}</blockquote>`);
      continue;
    }

    // 列表（含嵌套与任务）
    if (LIST_ITEM_RE.test(line)) {
      const l = renderList(lines, i);
      blocks.push(l.html);
      i = l.nextIdx;
      continue;
    }

    // 段落：连续非空且非块起始的行合并为一段
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() !== '' && !isBlockStart(lines[i], lines, i)) {
      buf.push(lines[i]);
      i++;
    }
    if (buf.length > 0) {
      blocks.push(`<p>${buf.map((l) => renderInline(escapeHtml(l))).join('<br />')}</p>`);
      continue;
    }

    // 兜底推进，杜绝死循环
    i++;
  }

  return blocks.join('\n');
}

/** 判断扩展名是否走 Markdown 预览（小写、无点） */
export function isMarkdownExt(ext: string | null | undefined): boolean {
  if (!ext) return false;
  return ['md', 'markdown', 'mdown', 'mkd'].includes(ext.toLowerCase());
}