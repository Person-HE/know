// src/server/kb-doc/models/Document.ts
import {
  DataTypes,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
  type Sequelize,
  type NonAttribute,
} from 'sequelize';
import { KnowledgeBase } from './KnowledgeBase';
import {
  DOCUMENT_STATUS,
  DOCUMENT_TYPE,
  type DocumentStatus,
  type DocumentType,
} from '../types';
import { MAX_FILE_SIZE_BYTES } from '../../common/index';

/** 解析附加元数据（metadata JSON 列强类型契约） */
export interface DocumentMetadata {
  exif?: { make?: string; model?: string; dateTime?: string };
  codec?: string;
  bitrate?: number;
  ocrApplied?: boolean;
  ocrLangs?: string[];
  encoding?: string;
  extractor?: string;
  /** 二进制兜底原因 */
  unsupportedReason?: string;
}

/** 知识库内文档节点（v2.0：目录也入库 doc_type='dir'；ID 确定性） */
export class Document extends Model<
  InferAttributes<Document>,
  InferCreationAttributes<Document>
> {
  declare id: string;
  declare kbId: number;
  /** 相对概念根路径（正斜杠、无..，如 'a/b.md'） */
  declare relPath: string;
  declare name: string;
  /** 小写无点扩展名；目录为 '' */
  declare ext: string;
  declare docType: DocumentType;
  declare sizeBytes: number;
  declare mtimeMs: number;
  declare sha256: CreationOptional<string | null>;
  /** pending → parsing → indexed | failed */
  declare status: CreationOptional<DocumentStatus>;
  /** 提取的纯文本（≤200MB 截断；ai-engine 经 getParsedText 消费） */
  declare parsedText: CreationOptional<string | null>;
  declare pageCount: CreationOptional<number | null>;
  declare durationMs: CreationOptional<number | null>;
  declare width: CreationOptional<number | null>;
  declare height: CreationOptional<number | null>;
  declare metadata: CreationOptional<DocumentMetadata>;
  declare parseErrorCode: CreationOptional<string | null>;
  declare indexedAt: CreationOptional<Date | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  declare kb?: NonAttribute<KnowledgeBase>;

  public static initModel(sequelize: Sequelize): typeof Document {
    Document.init(
      {
        id: { type: DataTypes.STRING(48), primaryKey: true, allowNull: false, field: 'id' },
        kbId: {
          type: DataTypes.INTEGER,
          allowNull: false,
          field: 'kb_id',
          validate: { min: 1 },
        },
        relPath: {
          type: DataTypes.TEXT,
          allowNull: false,
          field: 'rel_path',
          validate: {
            notEmpty: true,
            len: [1, 1024],
            isValidRelPath: (v: unknown) => {
              if (typeof v !== 'string') return;
              if (v.includes('\\') || v.includes('\0') || v.startsWith('/') || v.includes('..')) {
                throw new Error('rel_path 必须为正斜杠相对路径且不含 ..');
              }
            },
          },
        },
        name: {
          type: DataTypes.STRING(512),
          allowNull: false,
          field: 'name',
          validate: { notEmpty: true, len: [1, 512] },
        },
        ext: {
          type: DataTypes.STRING(16),
          allowNull: false,
          defaultValue: '',
          field: 'ext',
          validate: { len: [0, 16] },
        },
        docType: {
          type: DataTypes.STRING(8),
          allowNull: false,
          field: 'doc_type',
          validate: { isIn: [DOCUMENT_TYPE] },
        },
        sizeBytes: {
          type: DataTypes.BIGINT,
          allowNull: false,
          defaultValue: 0,
          field: 'size_bytes',
          validate: { min: 0, max: MAX_FILE_SIZE_BYTES },
        },
        mtimeMs: {
          type: DataTypes.BIGINT,
          allowNull: false,
          defaultValue: 0,
          field: 'mtime_ms',
          validate: { min: 0 },
        },
        sha256: {
          type: DataTypes.STRING(64),
          allowNull: true,
          defaultValue: null,
          field: 'sha256',
          validate: { len: [0, 64] },
        },
        status: {
          type: DataTypes.STRING(16),
          allowNull: false,
          defaultValue: 'pending',
          field: 'status',
          validate: { isIn: [DOCUMENT_STATUS] },
        },
        parsedText: {
          type: DataTypes.TEXT,
          allowNull: true,
          defaultValue: null,
          field: 'parsed_text',
        },
        pageCount: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null, field: 'page_count' },
        durationMs: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null, field: 'duration_ms' },
        width: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null, field: 'width' },
        height: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null, field: 'height' },
        metadata: {
          type: DataTypes.TEXT,
          allowNull: false,
          defaultValue: '{}',
          field: 'metadata',
          get(): DocumentMetadata {
            const raw = this.getDataValue('metadata') as unknown as string | null;
            if (!raw) return {};
            try {
              return JSON.parse(raw) as DocumentMetadata;
            } catch {
              return {};
            }
          },
          set(value: DocumentMetadata): void {
            this.setDataValue('metadata', JSON.stringify(value ?? {}) as unknown as DocumentMetadata);
          },
        },
        parseErrorCode: {
          type: DataTypes.STRING(8),
          allowNull: true,
          defaultValue: null,
          field: 'parse_error_code',
        },
        indexedAt: { type: DataTypes.DATE, allowNull: true, defaultValue: null, field: 'indexed_at' },
        createdAt: { type: DataTypes.DATE, allowNull: false, field: 'created_at' },
        updatedAt: { type: DataTypes.DATE, allowNull: false, field: 'updated_at' },
      },
      {
        sequelize,
        modelName: 'Document',
        tableName: 'document',
        timestamps: true,
        underscored: true,
        indexes: [
          { name: 'uq_document_kb_path', unique: true, fields: ['kb_id', 'rel_path'] },
          { name: 'ix_document_mtime', fields: ['kb_id', 'mtime_ms'] },
          { name: 'ix_document_created', fields: ['kb_id', 'created_at'] },
          { name: 'ix_document_status', fields: ['kb_id', 'status'] },
        ],
      },
    );
    return Document;
  }

  public static associate(): void {
    Document.belongsTo(KnowledgeBase, { foreignKey: 'kbId', targetKey: 'id', as: 'kb' });
    KnowledgeBase.hasMany(Document, { foreignKey: 'kbId', sourceKey: 'id', as: 'documents' });
  }
}