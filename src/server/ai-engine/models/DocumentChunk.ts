// src/server/ai-engine/models/DocumentChunk.ts
import {
  DataTypes,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
  type Sequelize,
} from 'sequelize';

/** 文档分块（不可变：仅有 created_at，无 updated_at） */
export class DocumentChunk extends Model<
  InferAttributes<DocumentChunk>,
  InferCreationAttributes<DocumentChunk>
> {
  declare id: CreationOptional<string>;
  declare docId: string;
  declare kbId: string;
  declare chunkIndex: number;
  declare text: string;
  declare tokenCount: number;
  declare pageNo: CreationOptional<number | null>;
  declare startOffset: number;
  declare endOffset: number;
  declare vectorId: CreationOptional<string | null>;
  declare createdAt: CreationOptional<Date>;

  public static initModel(sequelize: Sequelize): typeof DocumentChunk {
    DocumentChunk.init(
      {
        id: {
          type: DataTypes.UUID,
          allowNull: false,
          primaryKey: true,
          defaultValue: DataTypes.UUIDV4,
          field: 'id',
        },
        docId: {
          type: DataTypes.TEXT,
          allowNull: false,
          field: 'doc_id',
        },
        kbId: {
          type: DataTypes.TEXT,
          allowNull: false,
          field: 'kb_id',
        },
        chunkIndex: {
          type: DataTypes.INTEGER,
          allowNull: false,
          field: 'chunk_index',
          validate: { min: 0 },
        },
        text: {
          type: DataTypes.TEXT,
          allowNull: false,
          field: 'text',
          validate: { len: [1, 20000] },
        },
        tokenCount: {
          type: DataTypes.INTEGER,
          allowNull: false,
          field: 'token_count',
          validate: { min: 0 },
        },
        pageNo: {
          type: DataTypes.INTEGER,
          allowNull: true,
          defaultValue: null,
          field: 'page_no',
        },
        startOffset: {
          type: DataTypes.INTEGER,
          allowNull: false,
          field: 'start_offset',
          validate: { min: 0 },
        },
        endOffset: {
          type: DataTypes.INTEGER,
          allowNull: false,
          field: 'end_offset',
          validate: { min: 0 },
        },
        vectorId: {
          type: DataTypes.TEXT,
          allowNull: true,
          defaultValue: null,
          field: 'vector_id',
        },
        createdAt: { type: DataTypes.DATE, allowNull: false, field: 'created_at' },
      },
      {
        sequelize,
        modelName: 'DocumentChunk',
        tableName: 'document_chunks',
        timestamps: false,
        underscored: true,
        indexes: [
          {
            name: 'uq_chunk_doc_index',
            unique: true,
            fields: ['doc_id', 'chunk_index'],
          },
          {
            name: 'ix_chunk_kb',
            fields: ['kb_id'],
          },
        ],
      },
    );
    return DocumentChunk;
  }

  public static associate(): void {
    // no foreign keys — vector IDs reference vec_chunks virtual table
  }
}
