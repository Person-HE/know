// src/server/common/models/AppSetting.ts
import {
  DataTypes,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
  type Sequelize,
} from 'sequelize';

/** 配置值在解密后应被反序列化成的目标类型 */
export type SettingValueType = 'string' | 'number' | 'boolean' | 'json';

/** 配置项键名。真源为 constants/settingKeys.ts 的 SETTING_KEYS，此处用 string 承载以避免循环 import */
export type SettingKeyColumn = string;

export class AppSetting extends Model<
  InferAttributes<AppSetting>,
  InferCreationAttributes<AppSetting>
> {
  /** 配置项键名，主键。形如 'ai.apiKey' */
  declare key: SettingKeyColumn;
  /** AES-256-GCM 密文的 Base64 表示 */
  declare valueEnc: string;
  /** 12 字节随机 IV 的 Base64 表示，长度恒为 16 */
  declare iv: string;
  /** 16 字节 GCM 认证标签的 Base64 表示，长度恒为 24 */
  declare authTag: string;
  /** 是否敏感项：true 时对外 DTO 必须脱敏 */
  declare isSecret: boolean;
  /** 解密后的反序列化目标类型 */
  declare valueType: SettingValueType;
  /** 中文说明，可为空 */
  declare description: CreationOptional<string | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  public static initModel(sequelize: Sequelize): typeof AppSetting {
    AppSetting.init(
      {
        key: {
          type: DataTypes.STRING(64),
          primaryKey: true,
          allowNull: false,
          field: 'key',
          validate: { notEmpty: true, len: [1, 64] },
        },
        valueEnc: {
          type: DataTypes.TEXT,
          allowNull: false,
          field: 'value_enc',
          validate: { len: [1, 8192] },
        },
        iv: {
          type: DataTypes.STRING(16),
          allowNull: false,
          field: 'iv',
          validate: { len: [16, 16] },
        },
        authTag: {
          type: DataTypes.STRING(24),
          allowNull: false,
          field: 'auth_tag',
          validate: { len: [24, 24] },
        },
        isSecret: {
          type: DataTypes.BOOLEAN,
          allowNull: false,
          defaultValue: false,
          field: 'is_secret',
        },
        valueType: {
          type: DataTypes.STRING(8),
          allowNull: false,
          defaultValue: 'string',
          field: 'value_type',
          validate: { isIn: [['string', 'number', 'boolean', 'json']] },
        },
        description: {
          type: DataTypes.STRING(200),
          allowNull: true,
          defaultValue: null,
          field: 'description',
        },
        createdAt: { type: DataTypes.DATE, allowNull: false, field: 'created_at' },
        updatedAt: { type: DataTypes.DATE, allowNull: false, field: 'updated_at' },
      },
      {
        sequelize,
        modelName: 'AppSetting',
        tableName: 'app_settings',
        timestamps: true,
        underscored: true,
        indexes: [
          { name: 'idx_app_settings_is_secret', fields: ['is_secret'] },
          { name: 'idx_app_settings_updated_at', fields: ['updated_at'] },
        ],
      },
    );
    return AppSetting;
  }

  /** 独立表：无关联，见 03_module_spec_common.md §2.3。禁止后续补加关联。 */
  public static associate(): void {
    // intentionally empty
  }
}
