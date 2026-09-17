// src/server/common/dto/AppSettingDto.ts
import type { JsonValue } from '../types/JsonValue';
import type { SettingValueType } from '../models/AppSetting';
import type { SettingKeyMeta } from '../constants/settingKeys';
import { maskSecret } from '../utils/redact';

/**
 * 对外暴露的单个配置项。
 * ⚠️ 安全铁律：isSecret === true 时，value 字段必须是脱敏串，
 *    任何路径都不得把明文 API Key 放进本 DTO（NFR 7.2）。
 */
export interface AppSettingDto {
  /** 配置项键名，如 'ai.apiKey' */
  key: string;
  /**
   * 配置项值。
   * - isSecret=false：解密后的真实值（string / number / boolean / JSON）
   * - isSecret=true ：脱敏串，如 'sk-****abcd'
   * - 未设置过     ：null
   */
  value: JsonValue | null;
  /** 值类型，供前端选择输入控件（文本框 / 数字框 / 开关） */
  valueType: SettingValueType;
  /** 是否敏感项。前端据此渲染为密码框并显示"重新填写将覆盖"提示 */
  isSecret: boolean;
  /** 该项是否已被用户设置过。false 表示当前生效的是默认值 */
  isConfigured: boolean;
  /** 中文说明 */
  description: string;
  /** 最后修改时间 ISO8601；未设置过时为 null */
  updatedAt: string | null;
}

/** 按 valueType 把明文串反序列化为 JsonValue（R6）；json 解析失败降级为原字符串 */
export function deserializeByType(plain: string, type: SettingValueType): JsonValue {
  switch (type) {
    case 'number':
      return Number(plain);
    case 'boolean':
      return plain === 'true';
    case 'json':
      try {
        return JSON.parse(plain) as JsonValue;
      } catch {
        return plain;
      }
    case 'string':
    default:
      return plain;
  }
}

/**
 * AppSetting → AppSettingDto 的唯一转换入口（R1）。
 * 调用方须先完成解密（敏感项传明文，本函数负责脱敏），禁止在别处手工拼 DTO。
 *
 * @param input.key        配置键
 * @param input.plain      已解密的明文；未配置或解密失败传 null
 * @param input.isConfigured 是否已落库
 * @param input.meta       白名单元数据（type / isSecret / defaultValue / description）
 * @param input.updatedAt  落库行的 updatedAt 的 ISO 字符串；未配置为 null
 */
export function toAppSettingDto(input: {
  key: string;
  plain: string | null;
  isConfigured: boolean;
  meta: SettingKeyMeta;
  updatedAt: string | null;
}): AppSettingDto {
  let value: JsonValue | null;
  if (input.plain === null) {
    // 未配置：回落白名单默认值；默认值为 null 则 value=null（R4）
    value =
      input.meta.defaultValue === null
        ? null
        : deserializeByType(String(input.meta.defaultValue), input.meta.type);
  } else if (input.meta.isSecret) {
    // 敏感项恒脱敏（R2），绝不回显明文
    value = maskSecret(input.plain);
  } else {
    // 非敏感项按 valueType 反序列化（R6）
    value = deserializeByType(input.plain, input.meta.type);
  }
  return {
    key: input.key,
    value,
    valueType: input.meta.type,
    isSecret: input.meta.isSecret,
    isConfigured: input.isConfigured,
    description: input.meta.description,
    updatedAt: input.updatedAt,
  };
}
