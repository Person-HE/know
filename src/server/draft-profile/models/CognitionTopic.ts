// src/server/draft-profile/models/CognitionTopic.ts
import {
  DataTypes,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
  type Sequelize,
} from 'sequelize';
import type { TopicStatus } from './enums';

/**
 * 主题册：把零散认知碎片围绕同一主题收拢成有序结构，解决"零散、不成体系"。
 * sortOrder 为结构性 JSON（如 ["claim","evidence","boundary","cases","phrasing"] 或多项碎片 id 的顺序）。
 */
export class CognitionTopic extends Model<
  InferAttributes<CognitionTopic>,
  InferCreationAttributes<CognitionTopic>
> {
  declare id: CreationOptional<string>;
  declare title: string;
  declare sortOrder: CreationOptional<string>;
  declare pieceCount: CreationOptional<number>;
  declare status: CreationOptional<TopicStatus>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  public static initModel(sequelize: Sequelize): typeof CognitionTopic {
    CognitionTopic.init(
      {
        id: {
          type: DataTypes.UUID,
          primaryKey: true,
          allowNull: false,
          defaultValue: DataTypes.UUIDV4,
          field: 'id',
        },
        title: {
          type: DataTypes.STRING(120),
          allowNull: false,
          field: 'title',
        },
        sortOrder: {
          type: DataTypes.TEXT,
          allowNull: false,
          defaultValue: '[]',
          field: 'sort_order',
        },
        pieceCount: {
          type: DataTypes.INTEGER,
          allowNull: false,
          defaultValue: 0,
          field: 'piece_count',
          validate: { min: 0 },
        },
        status: {
          type: DataTypes.STRING(12),
          allowNull: false,
          defaultValue: 'open',
          field: 'status',
        },
        createdAt: { type: DataTypes.DATE, allowNull: false, field: 'created_at' },
        updatedAt: { type: DataTypes.DATE, allowNull: false, field: 'updated_at' },
      },
      {
        sequelize,
        modelName: 'CognitionTopic',
        tableName: 'cognition_topics',
        timestamps: true,
        underscored: true,
        indexes: [{ name: 'idx_cognition_topic_status', fields: ['status'] }],
      },
    );
    return CognitionTopic;
  }
}