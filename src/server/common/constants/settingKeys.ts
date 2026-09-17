// src/server/common/constants/settingKeys.ts
import type { SettingValueType } from '../models/AppSetting';

export interface SettingKeyMeta {
  /** 值类型 */
  type: SettingValueType;
  /** 是否敏感（决定 DTO 是否脱敏） */
  isSecret: boolean;
  /** 未配置时的生效默认值；null 表示无默认值（必须由用户配置） */
  defaultValue: string | number | boolean | null;
  /** 中文说明 */
  description: string;
  /** 数值下限（仅 type='number'） */
  min?: number;
  /** 数值上限（仅 type='number'） */
  max?: number;
  /** 字符串枚举取值（仅 type='string'） */
  enumValues?: readonly string[];
  /** 字符串格式正则（仅 type='string'） */
  pattern?: RegExp;
}

export const SETTING_KEYS = {
  'ai.provider': {
    type: 'string', isSecret: false, defaultValue: 'openai-compat',
    description: '对话/生成 AI 供应商类型', enumValues: ['openai-compat'] as const,
  },
  'ai.embeddingProvider': {
    type: 'string', isSecret: false, defaultValue: 'local',
    description: '向量化供应商：local=本地模型（Ollama nomic-embed-text）；api=远端 OpenAI 兼容 /v1/embeddings',
    enumValues: ['local', 'api'] as const,
  },
  'ai.baseUrl': {
    type: 'string', isSecret: false, defaultValue: null,
    description: 'AI 服务基础地址', pattern: /^https?:\/\/[^\s]+$/,
  },
  'ai.apiKey': {
    type: 'string', isSecret: true, defaultValue: null,
    description: 'AI 服务 API Key（AES-256-GCM 加密存储，不可回读明文）',
  },
  'ai.chatModel': {
    type: 'string', isSecret: false, defaultValue: null, description: '对话模型名称',
  },
  'ai.embeddingModel': {
    type: 'string', isSecret: false, defaultValue: null, description: '向量化模型名称',
  },
  'ai.embeddingBaseUrl': {
    type: 'string', isSecret: false, defaultValue: null,
    description: '向量化服务独立基础地址（ai.embeddingProvider=api 时生效；留空复用 ai.baseUrl，需该 API 支持 /v1/embeddings）',
    pattern: /^https?:\/\/[^\s]+$/,
  },
  'ai.timeoutMs': {
    type: 'number', isSecret: false, defaultValue: 180000,
    description: 'AI 调用超时（毫秒，NFR 7.1 规定 180000）', min: 1000, max: 600000,
  },
  'app.maxConcurrentTasks': {
    type: 'number', isSecret: false, defaultValue: 2,
    description: '最大并发耗时任务数（NFR 7.1 规定 2）', min: 1, max: 2,
  },
  'app.diskWarnThresholdBytes': {
    type: 'number', isSecret: false, defaultValue: 524288000,
    description: '磁盘预警阈值（字节，NFR 7.1 规定 500MB）', min: 104857600, max: 10737418240,
  },
  'app.logLevel': {
    type: 'string', isSecret: false, defaultValue: 'info',
    description: '日志级别', enumValues: ['debug', 'info', 'warn', 'error'] as const,
  },
  'profile.onboardingRounds': {
    type: 'number', isSecret: false, defaultValue: 5,
    description: '画像初始化对话轮数上限（US-06 默认 5，可调至 10）', min: 1, max: 10,
  },
} as const satisfies Record<string, SettingKeyMeta>;

export type SettingKey = keyof typeof SETTING_KEYS;
