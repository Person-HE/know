// src/server/draft-profile/models/ProfileCoverage.ts
import {
  DataTypes,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
  type Sequelize,
} from 'sequelize';
import type { CognitionCategory, CognitionDomain } from './enums';

/**
 * 认知覆盖矩阵：一行 = 一个 category × domain 坐标。
 * 用于"全范围覆盖"：标记已覆盖条数与单薄度，驱动线索唤醒的选题补全。
 */
export class ProfileCoverage extends Model<
  InferAttributes<ProfileCoverage>,
  InferCreationAttributes<ProfileCoverage>
> {
  declare id: CreationOptional<string>;
  declare category: CognitionCategory;
  declare domain: CognitionDomain;
  declare itemCount: CreationOptional<number>;
  declare thinness: CreationOptional<number>;
  declare updatedAt: CreationOptional<Date>;
  declare createdAt: CreationOptional<Date>;

  public static initModel(sequelize: Sequelize): typeof ProfileCoverage {
    ProfileCoverage.init(
      {
        id: {
          type: DataTypes.UUID,
          primaryKey: true,
          allowNull: false,
          defaultValue: DataTypes.UUIDV4,
          field: 'id',
        },
        category: {
          type: DataTypes.STRING(16),
          allowNull: false,
          field: 'category',
        },
        domain: {
          type: DataTypes.STRING(16),
          allowNull: false,
          field: 'domain',
        },
        itemCount: {
          type: DataTypes.INTEGER,
          allowNull: false,
          defaultValue: 0,
          field: 'item_count',
          validate: { min: 0 },
        },
        thinness: {
          type: DataTypes.FLOAT,
          allowNull: false,
          defaultValue: 0,
          field: 'thinness',
          validate: { min: 0, max: 1 },
        },
        createdAt: { type: DataTypes.DATE, allowNull: false, field: 'created_at' },
        updatedAt: { type: DataTypes.DATE, allowNull: false, field: 'updated_at' },
      },
      {
        sequelize,
        modelName: 'ProfileCoverage',
        tableName: 'profile_coverage',
        timestamps: true,
        underscored: true,
        indexes: [
          { name: 'uq_profile_coverage_cat_domain', unique: true, fields: ['category', 'domain'] },
        ],
      },
    );
    return ProfileCoverage;
  }
}