// src/server/kb-doc/dto/requests.ts
import { z } from 'zod';
import { DOCUMENT_STATUS } from '../types';
import {
  MAX_EDITABLE_CONTENT_CHARS,
  MAX_KB_DESC_LEN,
  MAX_KB_NAME_LEN,
} from '../constants/knowledgeBase';

/** POST /api/v1/knowledge-bases */
export const createKbSchema = z
  .object({
    name: z.string().trim().min(1, '库名不能为空').max(MAX_KB_NAME_LEN, `库名不超过${MAX_KB_NAME_LEN}字`),
    description: z.string().trim().max(MAX_KB_DESC_LEN).nullable().default(null),
  })
  .strict();
export type CreateKbRequest = z.infer<typeof createKbSchema>;

/** PUT /api/v1/knowledge-bases/:kbId —— 至少一项 */
export const updateKbSchema = z
  .object({
    name: z.string().trim().min(1).max(MAX_KB_NAME_LEN).optional(),
    description: z.string().trim().max(MAX_KB_DESC_LEN).nullable().optional(),
  })
  .strict()
  .refine((v) => v.name !== undefined || v.description !== undefined, {
    message: '至少提供一个待更新字段',
  });
export type UpdateKbRequest = z.infer<typeof updateKbSchema>;

/** PUT /api/v1/knowledge-bases/:kbId/readonly */
export const setReadonlySchema = z.object({ isReadonly: z.boolean() }).strict();
export type SetReadonlyRequest = z.infer<typeof setReadonlySchema>;

/** POST /api/v1/knowledge-bases/:kbId/imports */
export const startImportSchema = z
  .object({
    /** 导入目标：相对概念根路径（'' 或 '/' = 整库） */
    target: z.string().trim().max(1024).default('/'),
    recursive: z.boolean().default(true),
  })
  .strict();
export type StartImportRequest = z.infer<typeof startImportSchema>;

/** POST /api/v1/knowledge-bases/:kbId/scan */
export const scanSchema = z
  .object({
    dir: z.string().trim().max(1024).default('/'),
  })
  .strict();
export type ScanRequest = z.infer<typeof scanSchema>;

/**
 * POST /api/v1/knowledge-bases/:kbId/documents —— 新建 Markdown 文档。
 * 文件名默认「未命名.md」，已带 .md 后缀则保留，否则自动补全；同名自动去重。
 */
export const createDocumentSchema = z
  .object({
    /** 目标目录（相对库根；'' 或 '/' = 库根） */
    dir: z.string().trim().max(1024).default('/'),
    name: z
      .string()
      .trim()
      .min(1, '文件名不能为空')
      .max(120, '文件名过长')
      .regex(/^[^/\\:*?"<>|\u0000-\u001f]+$/, '文件名包含非法字符')
      .default('未命名.md')
      .transform((v) => (/\.md$/i.test(v) ? v : `${v}.md`)),
  })
  .strict();
export type CreateDocumentRequest = z.infer<typeof createDocumentSchema>;

/** PUT /api/v1/documents/:docId/content —— 编辑器写回 */
export const updateDocumentContentSchema = z
  .object({
    /** 完整文件内容（全量覆盖，非增量 diff） */
    content: z.string().max(MAX_EDITABLE_CONTENT_CHARS, '内容超出可编辑上限'),
    /** 乐观锁：编辑前读到的文件 SHA-256；与实际不一致则拒绝（KBB010） */
    expectedSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/, 'expectedSha256 格式不合法')
      .optional()
      .nullable(),
  })
  .strict();
export type UpdateDocumentContentRequest = z.infer<typeof updateDocumentContentSchema>;

/** GET /api/v1/knowledge-bases/:kbId/documents（Query） */
export const listDocumentsSchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(200).default(20),
    sort: z.enum(['filename', 'changed', 'created']).default('filename'),
    dir: z.string().trim().max(1024).optional(),
    ext: z
      .union([z.string().trim().toLowerCase().max(16), z.array(z.string().trim().toLowerCase().max(16)).max(20)])
      .optional(),
    title: z.string().trim().max(200).optional(),
    status: z
      .union([z.enum(DOCUMENT_STATUS), z.array(z.enum(DOCUMENT_STATUS)).max(4)])
      .optional(),
    changedFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    changedUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    createdFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    createdUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    tag: z.string().trim().max(100).optional(),
    resolved: z.coerce.boolean().default(false),
  })
  .strict();
export type ListDocumentsRequest = z.infer<typeof listDocumentsSchema>;

/** 入参标准化：ext/status 的 union → array */
export function normalizeListParams(input: ListDocumentsRequest): {
  ext: string[] | undefined;
  status: (typeof DOCUMENT_STATUS)[number][] | undefined;
} {
  const ext = Array.isArray(input.ext) ? input.ext : input.ext !== undefined ? [input.ext] : undefined;
  const status = Array.isArray(input.status)
    ? input.status
    : input.status !== undefined
      ? [input.status]
      : undefined;
  return { ext, status };
}