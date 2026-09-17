// src/server/common/dto/requests.ts
import { z } from 'zod';
import { SETTING_KEYS, type SettingKey, type SettingKeyMeta } from '../constants/settingKeys';

/** 单条配置项更新指令 */
export interface UpdateSettingItem {
  /** 必须命中白名单，否则 SYSP003 */
  key: SettingKey;
  /**
   * 新值。
   * - string / number / boolean：写入（敏感项加密写入）
   * - null：删除该配置项（幂等，不存在也返回成功）
   * ⚠️ 不接受对象与数组：JSON 型配置项须由调用方序列化为 string 后传入
   */
  value: string | number | boolean | null;
}

/** PUT /api/v1/system/settings 的请求体 */
export interface UpdateSettingsRequest {
  /** 待更新项列表，1~32 条，key 不得重复 */
  items: UpdateSettingItem[];
}

/** 白名单 key 的 Zod 枚举。SETTING_KEYS 为 as const 对象，保证枚举与类型同源 */
const settingKeyEnum = z.enum(
  Object.keys(SETTING_KEYS) as [SettingKey, ...SettingKey[]],
);

const updateSettingItemSchema = z
  .object({
    key: settingKeyEnum,
    value: z.union([
      z.string().trim().max(4096),
      z.number().finite(),
      z.boolean(),
      z.null(),
    ]),
  })
  .strict()
  .superRefine((item, ctx) => {
    const meta = SETTING_KEYS[item.key] as SettingKeyMeta;
    if (item.value === null) {
      return; // null = 删除，恒合法
    }
    // 1) 类型一致性
    if (meta.type === 'number' && typeof item.value !== 'number') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `配置项 ${item.key} 需要数字类型` });
      return;
    }
    if (meta.type === 'boolean' && typeof item.value !== 'boolean') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `配置项 ${item.key} 需要布尔类型` });
      return;
    }
    if ((meta.type === 'string' || meta.type === 'json') && typeof item.value !== 'string') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `配置项 ${item.key} 需要字符串类型` });
      return;
    }
    // 2) 数值区间
    if (typeof item.value === 'number') {
      if (meta.min !== undefined && item.value < meta.min) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `配置项 ${item.key} 不得小于 ${meta.min}` });
      }
      if (meta.max !== undefined && item.value > meta.max) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `配置项 ${item.key} 不得大于 ${meta.max}` });
      }
    }
    // 3) 字符串枚举与正则
    if (typeof item.value === 'string') {
      if (meta.enumValues !== undefined && !meta.enumValues.includes(item.value)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `配置项 ${item.key} 取值必须为 ${meta.enumValues.join(' / ')}` });
      }
      if (meta.pattern !== undefined && !meta.pattern.test(item.value)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `配置项 ${item.key} 格式不正确` });
      }
      if (meta.isSecret && item.value.length === 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `配置项 ${item.key} 不允许为空串，如需清除请传 null` });
      }
    }
  });

export const updateSettingsRequestSchema = z
  .object({
    items: z
      .array(updateSettingItemSchema)
      .min(1, '至少提交 1 项配置')
      .max(32, '单次最多提交 32 项配置')
      .superRefine((items, ctx) => {
        const seen = new Set<string>();
        for (const it of items) {
          if (seen.has(it.key)) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, message: `配置项 ${it.key} 重复提交` });
          }
          seen.add(it.key);
        }
      }),
  })
  .strict();

/** 从 Zod schema 反推类型，保证 schema 与 TS 接口不漂移（契约测试断言二者一致） */
export type UpdateSettingsRequestParsed = z.infer<typeof updateSettingsRequestSchema>;
