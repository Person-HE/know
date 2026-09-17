export function fileExt(filename: string): string {
  const dotIndex = filename.lastIndexOf('.');
  if (dotIndex <= 0) return '';
  return filename.slice(dotIndex + 1).toLowerCase();
}

/**
 * 支持在线编辑的扩展名白名单（小写、无点）。
 *
 * 必须与后端 `kb-doc/constants/knowledgeBase.ts` 的 EDITABLE_TEXT_EXTS 保持一致：
 * 只收录「写回后可被同一提取器原样解析」的纯文本类型。
 * pdf / docx / xlsx / 图片 / 音视频 / 二进制写回会破坏文件结构，一律不在此列。
 */
const EDITABLE_TEXT_EXTS: ReadonlySet<string> = new Set([
  'md', 'markdown', 'mdown', 'mkd',
  'txt', 'log', 'csv', 'tsv',
  'json', 'jsonl', 'xml', 'yml', 'yaml', 'toml', 'ini', 'conf',
]);

/** 是否支持在线编辑（用于决定是否显示「编辑」入口） */
export function isEditableExt(ext: string | null | undefined): boolean {
  if (!ext) return false;
  return EDITABLE_TEXT_EXTS.has(ext.toLowerCase());
}
