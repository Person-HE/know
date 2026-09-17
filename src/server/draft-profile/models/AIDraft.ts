// src/server/draft-profile/models/AIDraft.ts
import {
  DataTypes,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
  type Sequelize,
} from 'sequelize';
import { DRAFT_STATUS, DRAFT_FORMATS, type DraftStatus, type DraftFormat } from './enums';

export class AIDraft extends Model<
  InferAttributes<AIDraft>,
  InferCreationAttributes<AIDraft>
> {
  declare id: CreationOptional<string>;
  declare kbId: string;
  declare targetDocId: string;
  declare draftPath: string;
  declare draftFormat: CreationOptional<DraftFormat>;
  declare originalHash: string;
  declare originalPath: string;
  declare instruction: string;
  declare status: CreationOptional<DraftStatus>;
  declare backupPath: CreationOptional<string | null>;
  declare manualActionRequired: CreationOptional<number>;
  declare confirmedAt: CreationOptional<Date | null>;
  declare rejectedAt: CreationOptional<Date | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  public static initModel(sequelize: Sequelize): typeof AIDraft {
    AIDraft.init(
      {
        id: {
          type: DataTypes.UUID,
          primaryKey: true,
          allowNull: false,
          defaultValue: DataTypes.UUIDV4,
          field: 'id',
        },
        kbId: {
          type: DataTypes.TEXT,
          allowNull: false,
          field: 'kb_id',
        },
        targetDocId: {
          type: DataTypes.TEXT,
          allowNull: false,
          field: 'target_doc_id',
        },
        draftPath: {
          type: DataTypes.TEXT,
          allowNull: false,
          field: 'draft_path',
          unique: true,
        },
        draftFormat: {
          type: DataTypes.STRING(8),
          allowNull: false,
          defaultValue: 'md',
          field: 'draft_format',
          validate: { isIn: [DRAFT_FORMATS] },
        },
        originalHash: {
          type: DataTypes.STRING(64),
          allowNull: false,
          field: 'original_hash',
          validate: { len: [0, 64] },
        },
        originalPath: {
          type: DataTypes.TEXT,
          allowNull: false,
          field: 'original_path',
        },
        instruction: {
          type: DataTypes.TEXT,
          allowNull: false,
          field: 'instruction',
        },
        status: {
          type: DataTypes.STRING(16),
          allowNull: false,
          defaultValue: 'pending',
          field: 'status',
          validate: { isIn: [DRAFT_STATUS] },
        },
        backupPath: {
          type: DataTypes.TEXT,
          allowNull: true,
          defaultValue: null,
          field: 'backup_path',
        },
        manualActionRequired: {
          type: DataTypes.INTEGER,
          allowNull: false,
          defaultValue: 0,
          field: 'manual_action_required',
          validate: { isIn: [[0, 1]] },
        },
        confirmedAt: { type: DataTypes.DATE, allowNull: true, defaultValue: null, field: 'confirmed_at' },
        rejectedAt: { type: DataTypes.DATE, allowNull: true, defaultValue: null, field: 'rejected_at' },
        createdAt: { type: DataTypes.DATE, allowNull: false, field: 'created_at' },
        updatedAt: { type: DataTypes.DATE, allowNull: false, field: 'updated_at' },
      },
      {
        sequelize,
        modelName: 'AIDraft',
        tableName: 'ai_drafts',
        timestamps: true,
        underscored: true,
        validate: {
          timestampsMatchStatus() {
            const self = this as unknown as AIDraft;
            const status = self.getDataValue('status');
            const confirmedAt = self.getDataValue('confirmedAt');
            const rejectedAt = self.getDataValue('rejectedAt');
            if (status === 'confirmed' || status === 'confirmed_sidecar') {
              if (!confirmedAt) {
                throw new Error('confirmed status 必须有 confirmed_at');
              }
            }
            if (status === 'rejected') {
              if (!rejectedAt) {
                throw new Error('rejected status 必须有 rejected_at');
              }
            }
          },
        },
        indexes: [
          { name: 'idx_ai_drafts_status_created', fields: ['status', 'created_at'] },
          { name: 'idx_ai_drafts_kb_status', fields: ['kb_id', 'status'] },
          { name: 'idx_ai_drafts_target_doc', fields: ['target_doc_id'] },
        ],
      },
    );
    return AIDraft;
  }
}
