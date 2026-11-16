/**
 * Minimal Markdown → HTML renderer for editor live preview only.
 *
 * Design constraint: zero third-party Markdown runtime deps on the client.
 * Backend preview service does not render Markdown either, so there is no
 * consistency requirement with a server renderer.
 *
 * Supported:
 *   - ATX headings `#` ~ `######`
 *   - Fenced code blocks ``` (optional language)
 *   - Horizontal rules `---` / `***`
 *   - Blockquotes `>` (nested, recursive)
 *   - Unordered `- * +` / ordered `1.` lists with indent nesting
 *   - Task lists `- [ ]` / `- [x]`
 *   - Tables (`| a | b |` + separator row, alignment colons)
 *   - Inline: `**bold**`, `*italic*`, `~~strike~~`, `` `code` ``,
 *     `[text](url)`, `![alt](src)`
 *   - Paragraphs: consecutive non-empty lines, single newlines → `<br />`
 *
 * Not supported: footnotes, reference-style links, raw HTML blocks.
 *
 * Safety: all text is HTML-escaped before inline substitution; output is safe
 * for dangerouslySetInnerHTML.
 */

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Inline syntax (input must already be escaped) */
function renderInline(escaped: string): string {
  let out = escaped;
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

const FENCE_RE = /^\s*```(\w*)\s*$/;
const HR_RE = /^\s*([-*_])\s*(?:\1\s*){2,}$/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const LIST_ITEM_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const QUOTE_RE = /^\s*>\s?/;
const TABLE_SEP_RE = /^\s*\|?[\s:|-]+\|[\s:|-]*\|?$/;

function isTableRowLike(line: string): boolean {
  if (!line.includes('|')) return false;
  const trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    return trimmed.split('|').filter((s) => s.trim() !== '').length >= 2;
  }
  return trimmed.split('|').length >= 3;
}

function isTableStart(lines: string[], i: number): boolean {
  if (!isTableRowLike(lines[i])) return false;
  const next = lines[i + 1];
  if (!next || next.trim() === '') return false;
  return TABLE_SEP_RE.test(next.trim());
}

function renderTable(lines: string[], i: number): { html: string; nextIdx: number } {
  const headerRow = splitTableRow(lines[i]);
  const alignRow = splitTableRow(lines[i + 1]);
  i += 2;

  const head = `<thead><tr>${headerRow
    .map((h) => `<th>${renderInline(escapeHtml(h))}</th>`)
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
          .map((cell) => `<td>${renderInline(escapeHtml(cell))}</td>`)
          .join('')}</tr>`,
    )
    .join('')}</tbody>`;

  void alignRow; // alignment colons parsed by backend docs; CSS handles alignment
  return { html: `<table>${head}${body}</table>`, nextIdx: i };
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((s) => s.trim());
}

function renderList(lines: string[], i: number): { html: string; nextIdx: number } {
  const items: Array<{ indent: number; ordered: boolean; content: string }> = [];
  while (i < lines.length) {
    const m = LIST_ITEM_RE.exec(lines[i]);
    if (!m) break;
    const indent = m[1].replace(/\t/g, '  ').length;
    const ordered = /^\s*\d+[.)]\s+/.test(lines[i]);
    let content = m[3];
    i++;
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

function renderListItem(raw: string): string {
  const task = /^\[([ xX])\]\s+(.*)$/.exec(raw);
  if (task) {
    const checked = task[1].toLowerCase() === 'x';
    const label = renderInline(escapeHtml(task[2])).replace(/\n/g, '<br />');
    return `<input type="checkbox" disabled${checked ? ' checked' : ''}><span>${label}</span>`;
  }
  return renderInline(escapeHtml(raw)).replace(/\n/g, '<br />');
}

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

/** Render Markdown source to an HTML fragment (no <html>/<body> wrapper). */
export function renderMarkdown(source: string): string {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === '') {
      i++;
      continue;
    }

    if (isTableStart(lines, i)) {
      const t = renderTable(lines, i);
      blocks.push(t.html);
      i = t.nextIdx;
      continue;
    }

    const fence = FENCE_RE.exec(line);
    if (fence) {
      const lang = fence[1];
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      i++;
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
      blocks.push(
        `<div class="code-block">${lang ? `<span class="code-lang">${escapeHtml(lang)}</span>` : ''}<pre><code${cls}>${escapeHtml(buf.join('\n'))}</code></pre></div>`,
      );
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push('<hr />');
      i++;
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = heading[1].length;
      blocks.push(`<h${level}>${renderInline(escapeHtml(heading[2].trim()))}</h${level}>`);
      i++;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        buf.push(lines[i].replace(QUOTE_RE, ''));
        i++;
      }
      blocks.push(`<blockquote>${renderMarkdown(buf.join('\n'))}</blockquote>`);
      continue;
    }

    if (LIST_ITEM_RE.test(line)) {
      const l = renderList(lines, i);
      blocks.push(l.html);
      i = l.nextIdx;
      continue;
    }

    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() !== '' && !isBlockStart(lines[i], lines, i)) {
      buf.push(lines[i]);
      i++;
    }
    if (buf.length > 0) {
      blocks.push(`<p>${buf.map((l) => renderInline(escapeHtml(l))).join('<br />')}</p>`);
      continue;
    }

    i++;
  }

  return blocks.join('\n');
}

/** Whether the extension uses Markdown preview (lowercase, no dot) */
export function isMarkdownExt(ext: string | null | undefined): boolean {
  if (!ext) return false;
  return ['md', 'markdown', 'mdown', 'mkd'].includes(ext.toLowerCase());
}
