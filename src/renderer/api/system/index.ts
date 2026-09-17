import client from '../client';
import type { ApiResponse, DiskInfo, HealthStatus } from '@/types';

export interface AppSettingItem {
  key: string;
  value: string | number | boolean | null;
}

export interface MaskedSetting {
  key: string;
  value: string | null;
  valueType: string;
  isSecret: boolean;
  isConfigured: boolean;
  description: string;
  updatedAt: string | null;
}

/**
 * 统一系统 API。
 *
 * 注意：此前同时存在 `api/system.ts` 与 `api/system/index.ts`，
 * 模块解析优先命中文件，导致本文件（含 health / disk）完全不生效，
 * 首页与设置页调用 `systemApi.health` 时取到的是旧版对象。
 * 现已合并为唯一入口，删掉遮蔽的 `system.ts`。
 */
export const systemApi = {
  /** 健康检查走 /internal（Electron 下由 kbBridge 提供 baseUrl） */
  health: async (): Promise<HealthStatus> => {
    const healthBase = window.kbBridge
      ? window.kbBridge.bootstrapUrl.replace(/\/internal\/bootstrap$/, '/internal')
      : '/internal';
    const res = await client.get<ApiResponse<HealthStatus>>('/health', { baseURL: healthBase });
    return res.data.data!;
  },

  getSettings: async (): Promise<MaskedSetting[]> => {
    const res = await client.get<ApiResponse<MaskedSetting[]>>('/system/settings');
    return res.data.data!;
  },

  // 后端 updateSettingsRequestSchema 约定请求体为 { items: [{ key, value }] }
  updateSettings: async (items: AppSettingItem[]): Promise<MaskedSetting[]> => {
    const res = await client.put<ApiResponse<MaskedSetting[]>>('/system/settings', { items });
    return res.data.data!;
  },

  getDiskInfo: async (): Promise<DiskInfo> => {
    const res = await client.get<ApiResponse<DiskInfo>>('/system/disk');
    return res.data.data!;
  },
};
