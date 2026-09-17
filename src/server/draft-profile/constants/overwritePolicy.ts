// src/server/draft-profile/constants/overwritePolicy.ts
import path from 'node:path';
import type { OverwritePolicy } from '../models/enums';

const TEXT_OVERWRITABLE_EXTS = ['.md', '.txt', '.markdown'];

export function classifyOverwritePolicy(filePath: string): OverwritePolicy {
  return TEXT_OVERWRITABLE_EXTS.includes(path.extname(filePath).toLowerCase()) ? 'overwrite' : 'sidecar';
}

export const SIDECAR_MANUAL_MESSAGE = '目标文件为非文本格式，AI草稿已保存为旁路文件，请手动处理。';
