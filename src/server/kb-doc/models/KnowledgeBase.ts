// src/server/kb-doc/models/KnowledgeBase.ts
import {
  DataTypes,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
  type Sequelize,
} from 'sequelize';

/** 知识库聚合根（v2.0：应用托管目录，概念根路径 = 库名，无外部绝对路径） */
export class KnowledgeBase extends Model<
  InferAttributes<KnowledgeBase>,
  InferCreationAttributes<KnowledgeBase>
> {
  declare id: CreationOptional<number>;
  /** 库名 = 目录名（≤50，全局唯一） */
  declare name: string;
  declare description: CreationOptional<string | null>;
  /** 只读开关（F-014；KBA001 拦截写路径） */
  declare isReadonly: CreationOptional<boolean>;
  /** 文档数缓存（写时重算 COUNT(*)） */
  declare docCount: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  public static initModel(sequelize: Sequelize): typeof KnowledgeBase {
    KnowledgeBase.init(
      {
        id: {
          type: DataTypes.INTEGER,
          autoIncrement: true,
          primaryKey: true,
          allowNull: false,
          field: 'id',
        },
        name: {
          type: DataTypes.STRING(100),
          allowNull: false,
          field: 'name',
          validate: { notEmpty: true, len: [1, 100] },
        },
        description: {
          type: DataTypes.STRING(200),
          allowNull: true,
          defaultValue: null,
          field: 'description',
        },
        isReadonly: {
          type: DataTypes.BOOLEAN,
          allowNull: false,
          defaultValue: false,
          field: 'is_readonly',
        },
        docCount: {
          type: DataTypes.INTEGER,
          allowNull: false,
          defaultValue: 0,
          field: 'doc_count',
          validate: { min: 0 },
        },
        createdAt: { type: DataTypes.DATE, allowNull: false, field: 'created_at' },
        updatedAt: { type: DataTypes.DATE, allowNull: false, field: 'updated_at' },
      },
      {
        sequelize,
        modelName: 'KnowledgeBase',
        tableName: 'knowledge_base',
        timestamps: true,
        underscored: true,
        indexes: [{ name: 'ix_kb_created', fields: ['created_at'] }],
      },
    );
    return KnowledgeBase;
  }

  public static associate(): void {
    // 关联由 Document 侧声明
  }
}