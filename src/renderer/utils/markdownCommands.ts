// src/renderer/utils/markdownCommands.ts
/**
 * Markdown 工具栏插入/包裹命令。
 *
 * 设计：所有命令都是纯函数，输入「当前全文 + 选区」，返回
 * 「新全文 + 新选区（光标位置）」，由 DocumentEditor 写入 textarea。
 * 这样配合 React 受控 textarea 也能精确还原光标，且命令可单测。
 */

export interface Sel {
  start: number;
  end: number;
}

export interface EditResult {
  text: string;
  sel: Sel;
}

/** 返回 pos 所在行的 [start, end]（end 为该行换行前位置） */
function lineBounds(text: string, pos: number): [number, number] {
  const before = text.lastIndexOf('\n', pos - 1);
  const after = text.indexOf('\n', pos);
  return [before + 1, after === -1 ? text.length : after];
}

/**
 * 行前缀切换：若选中行都已带 prefix 则移除（还原），否则全部加上。
 * 用于标题外的块级元素：引用、无序列表、有序列表、任务列表。
 */
export function toggleLinePrefix(text: string, sel: Sel, prefix: string): EditResult {
  const [sStart] = lineBounds(text, sel.start);
  const [, eEnd] = lineBounds(text, Math.max(sel.end - 1, 0));
  const block = text.slice(sStart, eEnd);
  const lines = block.split('\n');
  const allHave = lines.length > 0 && lines.every((l) => l.startsWith(prefix));
  const newBlock = lines.map((l) => (allHave ? l.slice(prefix.length) : prefix + l)).join('\n');
  const newText = text.slice(0, sStart) + newBlock + text.slice(eEnd);
  return { text: newText, sel: { start: sStart, end: sStart + newBlock.length } };
}

/** 标题切换：`#` * level；level=0 表示清除标题前缀 */
export function toggleHeading(text: string, sel: Sel, level: number): EditResult {
  const [sStart, sEnd] = lineBounds(text, sel.end);
  const line = text.slice(sStart, sEnd);
  const cleaned = line.replace(/^#{1,6}\s+/, '');
  const newLine = level === 0 ? cleaned : `${'#'.repeat(level)} ${cleaned}`;
  if (newLine === line) return { text, sel: { start: sel.start, end: sel.end } };
  const newText = text.slice(0, sStart) + newLine + text.slice(sEnd);
  const caret = sStart + newLine.length;
  return { text: newText, sel: { start: caret, end: caret } };
}

/** 行内包裹：`before${inner}after`。空选区时用 placeholder 占位并把光标置于其中 */
export function wrapSelection(
  text: string,
  sel: Sel,
  before: string,
  after: string,
  placeholder = '',
): EditResult {
  const inner = text.slice(sel.start, sel.end) || placeholder;
  const newText = text.slice(0, sel.start) + before + inner + after + text.slice(sel.end);
  const labelStart = sel.start + before.length;
  return { text: newText, sel: { start: labelStart, end: labelStart + inner.length } };
}

/** 代码/链接/图片等带占位文案的行内命令的统一入口 */
export function inlineCommand(
  text: string,
  sel: Sel,
  kind: 'bold' | 'italic' | 'strike' | 'code' | 'link' | 'image',
): EditResult {
  const hasSel = sel.start !== sel.end;
  switch (kind) {
    case 'bold':
      return wrapSelection(text, sel, '**', '**', hasSel ? '' : '加粗文字');
    case 'italic':
      return wrapSelection(text, sel, '*', '*', hasSel ? '' : '斜体文字');
    case 'strike':
      return wrapSelection(text, sel, '~~', '~~', hasSel ? '' : '删除线文字');
    case 'code':
      return wrapSelection(text, sel, '`', '`', hasSel ? '' : 'code');
    case 'link':
      return wrapSelection(text, sel, '[', '](https://)', hasSel ? '' : '链接文字');
    case 'image':
      return wrapSelection(
        text,
        sel,
        '![',
        '](https://example.com/image.png)',
        hasSel ? '' : '图片描述',
      );
  }
}

/** 代码块：包裹成 fenced block（可指定语言） */
export function toggleCodeBlock(text: string, sel: Sel, lang = ''): EditResult {
  const inner = text.slice(sel.start, sel.end);
  // 若选中内容本身就是一个 fenced block，则还原成纯文本
  const fenceRe = /^```\w*\n([\s\S]*?)(?:\n```)?$/;
  const existing = fenceRe.exec(inner.trim());
  if (existing) {
    const unBoxed = inner.trim().replace(fenceRe, '$1');
    const newText = text.slice(0, sel.start) + unBoxed + text.slice(sel.end);
    const end = sel.start + unBoxed.length;
    return { text: newText, sel: { start: sel.start, end } };
  }
  const langPrefix = lang ? lang : '';
  const wrapped = `\`\`\`${langPrefix}\n${inner || '在此输入代码…'}\n\`\`\``;
  const newText = text.slice(0, sel.start) + wrapped + text.slice(sel.end);
  const labelStart = sel.start + langPrefix.length + 4;
  const labelEnd = labelStart + (inner || '在此输入代码…').length;
  return { text: newText, sel: { start: labelStart, end: labelEnd } };
}

/** 引用：对选中行切换 `> ` 前缀 */
export function toggleQuote(text: string, sel: Sel): EditResult {
  return toggleLinePrefix(text, sel, '> ');
}

/** 无序列表 */
export function toggleUl(text: string, sel: Sel): EditResult {
  return toggleLinePrefix(text, sel, '- ');
}

/** 有序列表 */
export function toggleOl(text: string, sel: Sel): EditResult {
  return toggleLinePrefix(text, sel, '1. ');
}

/** 任务列表：`- [ ] ` 前缀切换（已勾选视为同前缀直接还原） */
export function toggleTaskList(text: string, sel: Sel): EditResult {
  // 统一识别 `- [ ] ` / `- [x] ` 作为同一种前缀，切换时一并还原
  return toggleLinePrefix2(text, sel, /^(- \[[ xX]\]\s+)/, () => '- [ ] ');
}

function toggleLinePrefix2(
  text: string,
  sel: Sel,
  re: RegExp,
  make: () => string,
): EditResult {
  const [sStart] = lineBounds(text, sel.start);
  const [, eEnd] = lineBounds(text, Math.max(sel.end - 1, 0));
  const block = text.slice(sStart, eEnd);
  const lines = block.split('\n');
  const allHave = lines.length > 0 && lines.every((l) => re.test(l));
  const newBlock = lines
    .map((l) => (allHave ? l.replace(re, '') : make() + l))
    .join('\n');
  const newText = text.slice(0, sStart) + newBlock + text.slice(eEnd);
  return { text: newText, sel: { start: sStart, end: sStart + newBlock.length } };
}

/** 分割线：在光标处行插入 `---` */
export function insertHr(text: string, sel: Sel): EditResult {
  const [sStart, sEnd] = lineBounds(text, sel.end);
  let newText = text.slice(0, sEnd) + '\n---\n' + text.slice(sEnd);
  let caret = sEnd + 1;
  // 空行开头时不额外加前导换行
  if (text.slice(0, sStart).trim() === '' && text.slice(0, sEnd).trim() === '') {
    newText = text.slice(0, sStart) + '---\n' + text.slice(sEnd);
    caret = sStart + 4;
  }
  void sStart;
  return { text: newText, sel: { start: caret, end: caret } };
}

/** 表格：插入 3x3 表格模板 */
export function insertTable(text: string, sel: Sel): EditResult {
  const [, sEnd] = lineBounds(text, sel.end);
  const tpl = '\n| 列 A | 列 B | 列 C |\n| --- | --- | --- |\n| 值 | 值 | 值 |\n';
  const newText = text.slice(0, sEnd) + tpl + text.slice(sEnd);
  return { text: newText, sel: { start: sEnd + tpl.length, end: sEnd + tpl.length } };
}