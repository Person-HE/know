import client from './client';
import type { ApiResponse, DiskInfo, HealthStatus } from '../types';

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
 * Unified system API.
 * Single module — no dual system.ts / system/index.ts shadowing.
 */
export const systemApi = {
  /** Health check uses /internal (kbBridge provides baseUrl under Electron) */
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

  // Backend updateSettingsRequestSchema: { items: [{ key, value }] }
  updateSettings: async (items: AppSettingItem[]): Promise<MaskedSetting[]> => {
    const res = await client.put<ApiResponse<MaskedSetting[]>>('/system/settings', { items });
    return res.data.data!;
  },

  getDiskInfo: async (): Promise<DiskInfo> => {
    const res = await client.get<ApiResponse<DiskInfo>>('/system/disk');
    return res.data.data!;
  },
};
