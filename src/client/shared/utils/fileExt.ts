export function fileExt(filename: string): string {
  const dotIndex = filename.lastIndexOf('.');
  if (dotIndex <= 0) return '';
  return filename.slice(dotIndex + 1).toLowerCase();
}

/**
 * Extensions that support in-browser editing (lowercase, no dot).
 * Must stay aligned with backend `kb-doc/constants/knowledgeBase.ts`
 * EDITABLE_TEXT_EXTS: only types whose write-back can be re-parsed by the
 * same extractor. pdf/docx/xlsx/images/media/binaries are excluded.
 */
const EDITABLE_TEXT_EXTS: ReadonlySet<string> = new Set([
  'md', 'markdown', 'mdown', 'mkd',
  'txt', 'log', 'csv', 'tsv',
  'json', 'jsonl', 'xml', 'yml', 'yaml', 'toml', 'ini', 'conf',
]);

/** Whether the extension supports online editing */
export function isEditableExt(ext: string | null | undefined): boolean {
  if (!ext) return false;
  return EDITABLE_TEXT_EXTS.has(ext.toLowerCase());
}
