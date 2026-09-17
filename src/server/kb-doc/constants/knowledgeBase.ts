// src/server/kb-doc/constants/knowledgeBase.ts
import path from 'node:path';
import { KB_DATA_DIR } from '../../common/index';

/**
 * 知识库目录与版本常量（v2.0：应用托管目录语义）。
 * 目录结构：%DATA%/<name>；删除 → %DATA%/<name>.deleted.<unixTsMs>（重命名保留）。
 */

/** 库名（= 目录名）长度上限（≤100，与前端 MAX_KB_NAME_LEN 对齐，KBP001） */
export const MAX_KB_NAME_LEN = 100;

/** 描述长度上限 */
export const MAX_KB_DESC_LEN = 200;

/** 数据文件元信息文件名（位于 %DATA%/<name>/kb.json；扫描/导入一律跳过，不入库） */
export const KB_META_FILENAME = 'kb.json';

/** 内部条目判定（应用托管文件不参与扫描/导入/列表）。
 *
 * 除 kb.json 外，还须排除编辑器自身产生的两类内部产物：
 *   - `.kb_backup/`：DocumentService.updateContent 写回前的自动备份（*.bak），
 *     以及历史迁移留下的归档副本；
 *   - `.drafts/`：草稿归档（*.archived）。
 * 这两者都在知识库根目录内、被 scan 递归发现。若不过滤，每次保存文档都会新增
 * 一条永久 pending 的"文档"行——用户看到的就是「总有文档一直解析中」。
 * 判定采用「点开头」+「备份/归档后缀」两条规则：前者覆盖所有隐藏目录与隐藏文件
 * （含 `.draft.*`、`.vite`、`.DS_Store` 等通用内部条目），后者兜住不点开头的 `.bak`。
 */
export function isKbInternalFile(name: string): boolean {
  if (name === KB_META_FILENAME) return true;
  if (name.startsWith('.')) return true;
  return BACKUP_FILE_PATTERN.test(name);
}

/** 编辑器/工具产生的备份与归档文件后缀（大小写不敏感）。 */
export const BACKUP_FILE_PATTERN = /\.(?:bak|archived|orig|rej|swp|tmp)$/i;

/** 知识库删除后缀模式：<name>.deleted.<unixTsMs> */
export const DELETED_SUFFIX_PATTERN = /^(.+)\.deleted\.(\d{10,13})$/;

export function isDeletedDirName(dirName: string): boolean {
  return DELETED_SUFFIX_PATTERN.test(dirName);
}

export function deletedDirName(name: string, unixTsMs: number): string {
  return `${name}.deleted.${unixTsMs}`;
}

/** 知识库物理根目录 = %DATA%/<name> */
export function kbRootDir(name: string): string {
  return path.join(KB_DATA_DIR, name);
}

/**
 * 版本号语义：YYYY.MM。导入降级时刻参数化到 2020.03，上限 2099.12。
 * "≤" 语义：目标版本取不超过当前库版本的最高可达版本。
 */
export const IMPORT_EPOCH_YEAR = 2020;
export const IMPORT_EPOCH_MONTH = 3;
export const IMPORT_MAX_YEAR = 2099;
export const KB_VERSION_PATTERN = /^(\d{4})\.(\d{1,2})$/;

/** 由当前日期推导当前库版本号，如 2026.08 */
export function currentKbVersion(now: Date = new Date()): string {
  return `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * 比较版本号。非法或超出 [2020.03, 2099.12] 视为不可达（返回 NaN 语义由调用方处理）。
 */
export function compareKbVersion(a: string, b: string): number {
  const am = KB_VERSION_PATTERN.exec(a);
  const bm = KB_VERSION_PATTERN.exec(b);
  if (!am || !bm) {
    throw new Error(`invalid kb version: '${a}' / '${b}'`);
  }
  const ay = Number(am[1]);
  const by = Number(bm[1]);
  if (ay !== by) return ay - by;
  return Number(am[2]) - Number(bm[2]);
}

/** 校验版本号是否落在支持区间内 */
export function isReachableKbVersion(v: string): boolean {
  const m = KB_VERSION_PATTERN.exec(v);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (year < IMPORT_EPOCH_YEAR || year > IMPORT_MAX_YEAR) return false;
  if (year === IMPORT_EPOCH_YEAR && month < IMPORT_EPOCH_MONTH) return false;
  return month >= 1 && month <= 12;
}

/** changed-since 最早支持日期（F-001 变更时间筛选），早于该日期按该日期解释 */
export const CHANGED_SINCE_MIN_DATE = '2026-01-01';

/** 目录层级硬上限（B≤32 级，越界子树跳过） */
export const MAX_KB_DIR_DEPTH = 32;

/** 目录扫描样本下限（汇总统计至少覆盖 128 个文件） */
export const SCAN_SAMPLE_MIN_FILES = 128;

/**
 * 支持在线编辑的扩展名白名单（小写、无点）。
 *
 * 只收录「纯文本可逆」类型：内容写回后可用同一提取器原样解析，不会破坏文件。
 * 未收录的类型（pdf/docx/xlsx/图片/音视频/二进制）写回会破坏文件结构，故一律拒绝。
 * 与 MarkdownExtractor.supportedExts + PlainTextExtractor.TEXT_EXTS 对齐，
 * 但显式排除脚本/锁文件等在知识库语境下不应被编辑的类型。
 */
export const EDITABLE_TEXT_EXTS: ReadonlySet<string> = new Set([
  'md', 'markdown', 'mdown', 'mkd',
  'txt', 'log', 'csv', 'tsv',
  'json', 'jsonl', 'xml', 'yml', 'yaml', 'toml', 'ini', 'conf',
]);

/** 单次编辑写回的字符数上限（约 2MB 字符；超限拒绝，避免内存与 DB 膨胀） */
export const MAX_EDITABLE_CONTENT_CHARS = 2 * 1024 * 1024;

/** 判断扩展名是否可在线编辑 */
export function isEditableTextExt(ext: string | null | undefined): boolean {
  if (!ext) return false;
  return EDITABLE_TEXT_EXTS.has(ext.toLowerCase());
}