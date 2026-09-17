// src/server/kb-doc/models/DocumentMeta.ts
import {
  DataTypes,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
  type Sequelize,
  type NonAttribute,
} from 'sequelize';
import { Document } from './Document';
import { META_SCOPE, type MetaScope } from '../types';

/**
 * 文档元数据（v2.0 新增）。system 键由 ai-engine 写入（title/summary/keywords），
 * user 键由 draft-profile 写入（tag）。小值存 value（JSON 串），大值（kb 级 chart）
 * 存 file_path（相对知识库根）。
 */
export class DocumentMeta extends Model<
  InferAttributes<DocumentMeta>,
  InferCreationAttributes<DocumentMeta>
> {
  declare docId: string;
  declare kbId: number;
  declare metaKey: string;
  declare scope: MetaScope;
  declare value: CreationOptional<string | null>;
  declare filePath: CreationOptional<string | null>;
  declare sortNo: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  declare doc?: NonAttribute<Document>;

  public static initModel(sequelize: Sequelize): typeof DocumentMeta {
    DocumentMeta.init(
      {
        docId: {
          type: DataTypes.STRING(48),
          primaryKey: true,
          allowNull: false,
          field: 'doc_id',
        },
        kbId: {
          type: DataTypes.INTEGER,
          allowNull: false,
          field: 'kb_id',
          validate: { min: 1 },
        },
        metaKey: {
          type: DataTypes.STRING(64),
          primaryKey: true,
          allowNull: false,
          field: 'meta_key',
          validate: { notEmpty: true, len: [1, 64] },
        },
        scope: {
          type: DataTypes.STRING(8),
          allowNull: false,
          defaultValue: 'system',
          field: 'scope',
          validate: { isIn: [META_SCOPE] },
        },
        value: {
          type: DataTypes.TEXT,
          allowNull: true,
          defaultValue: null,
          field: 'value',
        },
        filePath: {
          type: DataTypes.STRING(1024),
          allowNull: true,
          defaultValue: null,
          field: 'file_path',
        },
        sortNo: {
          type: DataTypes.INTEGER,
          allowNull: false,
          defaultValue: 0,
          field: 'sort_no',
          validate: { min: 0 },
        },
        createdAt: { type: DataTypes.DATE, allowNull: false, field: 'created_at' },
        updatedAt: { type: DataTypes.DATE, allowNull: false, field: 'updated_at' },
      },
      {
        sequelize,
        modelName: 'DocumentMeta',
        tableName: 'document_meta',
        timestamps: true,
        underscored: true,
        // 复合主键 (doc_id, meta_key)：由迁移声明；此处仅声明默认排序索引
        indexes: [{ name: 'ix_doc_meta_default', fields: ['kb_id', 'meta_key', 'sort_no'] }],
      },
    );
    return DocumentMeta;
  }

  public static associate(): void {
    DocumentMeta.belongsTo(Document, { foreignKey: 'docId', targetKey: 'id', as: 'doc' });
    Document.hasMany(DocumentMeta, { foreignKey: 'docId', sourceKey: 'id', as: 'metas' });
  }
}