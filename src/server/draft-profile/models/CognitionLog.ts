// src/server/draft-profile/models/CognitionLog.ts
import {
  DataTypes,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
  type Sequelize,
} from 'sequelize';

export class CognitionLog extends Model<
  InferAttributes<CognitionLog>,
  InferCreationAttributes<CognitionLog>
> {
  declare id: CreationOptional<string>;
  declare content: string;
  declare aiExtra: CreationOptional<string>;
  declare followUpRounds: CreationOptional<number>;
  declare followUpTranscript: CreationOptional<string>;
  declare vectorId: CreationOptional<string | null>;
  declare source: CreationOptional<string>;
  declare category: CreationOptional<string>;
  declare domain: CreationOptional<string>;
  declare topicId: CreationOptional<string | null>;
  declare confirmedAt: CreationOptional<Date | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  public static initModel(sequelize: Sequelize): typeof CognitionLog {
    CognitionLog.init(
      {
        id: {
          type: DataTypes.UUID,
          primaryKey: true,
          allowNull: false,
          defaultValue: DataTypes.UUIDV4,
          field: 'id',
        },
        content: {
          type: DataTypes.TEXT,
          allowNull: false,
          field: 'content',
        },
        aiExtra: {
          type: DataTypes.TEXT,
          allowNull: false,
          defaultValue: '{}',
          field: 'ai_extra',
        },
        followUpRounds: {
          type: DataTypes.INTEGER,
          allowNull: false,
          defaultValue: 0,
          field: 'follow_up_rounds',
          validate: { min: 0 },
        },
        followUpTranscript: {
          type: DataTypes.TEXT,
          allowNull: false,
          defaultValue: '[]',
          field: 'follow_up_transcript',
        },
        vectorId: {
          type: DataTypes.TEXT,
          allowNull: true,
          defaultValue: null,
          field: 'vector_id',
        },
        source: {
          type: DataTypes.STRING(16),
          allowNull: false,
          defaultValue: 'manual',
          field: 'source',
        },
        category: {
          type: DataTypes.STRING(16),
          allowNull: false,
          defaultValue: 'viewpoint',
          field: 'category',
        },
        domain: {
          type: DataTypes.STRING(16),
          allowNull: false,
          defaultValue: 'self',
          field: 'domain',
        },
        topicId: {
          type: DataTypes.UUID,
          allowNull: true,
          defaultValue: null,
          field: 'topic_id',
        },
        confirmedAt: {
          type: DataTypes.DATE,
          allowNull: true,
          defaultValue: null,
          field: 'confirmed_at',
        },
        createdAt: { type: DataTypes.DATE, allowNull: false, field: 'created_at' },
        updatedAt: { type: DataTypes.DATE, allowNull: false, field: 'updated_at' },
      },
      {
        sequelize,
        modelName: 'CognitionLog',
        tableName: 'cognition_logs',
        timestamps: true,
        underscored: true,
        indexes: [
          { name: 'idx_cognition_created', fields: ['created_at'] },
          { name: 'idx_cognition_followup', fields: ['follow_up_rounds'] },
          { name: 'idx_cognition_cat_domain', fields: ['category', 'domain'] },
          { name: 'idx_cognition_topic', fields: ['topic_id'] },
        ],
      },
    );
    return CognitionLog;
  }
}
