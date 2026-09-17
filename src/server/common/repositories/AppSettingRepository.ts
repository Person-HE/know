// src/server/common/repositories/AppSettingRepository.ts
import { AppSetting, type SettingValueType } from '../models/AppSetting';
import { BaseRepository } from '../db/BaseRepository';

/** upsertSetting 入参：纯数据，不含任何业务逻辑 */
export interface AppSettingUpsertInput {
  key: string;
  valueEnc: string;
  iv: string;
  authTag: string;
  isSecret: boolean;
  valueType: SettingValueType;
  description: string | null;
}

/**
 * AppSetting 语义化访问层。Service 层禁止写 SQL，全部经以下 5 个方法。
 * 所有落库异常由 BaseRepository 统一转译为 SYSF001。
 */
export class AppSettingRepository extends BaseRepository<AppSetting> {
  public constructor() {
    super(AppSetting);
  }

  public async findByKey(key: string): Promise<AppSetting | null> {
    return this.findById(key);
  }

  public async findAllOrdered(): Promise<AppSetting[]> {
    return this.findAll({ order: [['key', 'ASC']] });
  }

  public async upsertSetting(record: AppSettingUpsertInput): Promise<AppSetting> {
    const existing = await this.findById(record.key);
    if (existing === null) {
      return this.create({ ...record });
    }
    await this.update(
      {
        valueEnc: record.valueEnc,
        iv: record.iv,
        authTag: record.authTag,
        isSecret: record.isSecret,
        valueType: record.valueType,
        description: record.description,
      },
      { where: { key: record.key } },
    );
    const updated = await this.findById(record.key);
    if (updated === null) {
      // 理论上不会到达；兜底以防并发删除
      return this.create({ ...record });
    }
    return updated;
  }

  public async deleteByKey(key: string): Promise<number> {
    return this.delete({ where: { key } });
  }

  public async existsByKey(key: string): Promise<boolean> {
    const count = await this.count({ where: { key } });
    return count > 0;
  }
}
