// src/server/common/types/JsonValue.ts

/** 可被 JSON.stringify 无损序列化的原始值 */
export type JsonPrimitive = string | number | boolean | null;

/** 递归 JSON 值。全项目禁止使用 any / unknown，需要"任意结构"时用本类型 */
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

/** JSON 对象 */
export type JsonObject = { [key: string]: JsonValue };
