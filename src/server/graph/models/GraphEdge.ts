// src/server/graph/models/GraphEdge.ts
import {
  DataTypes,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
  type Sequelize,
  type NonAttribute,
  type ModelStatic,
} from 'sequelize';
import { RELATION_TYPES, EDGE_ORIGINS, type RelationType, type EdgeOrigin } from './graphEnums';
import { getSequelize } from '../../common/index';

/** 图谱连线（F-005：唯一约束 source_doc_id + target_doc_id + relation_type） */
export class GraphEdge extends Model<
  InferAttributes<GraphEdge>,
  InferCreationAttributes<GraphEdge>
> {
  declare id: CreationOptional<string>;
  declare kbId: number;
  declare sourceDocId: string;
  declare targetDocId: string;
  declare relationType: RelationType;
  declare relationDesc: CreationOptional<string>;
  declare confidence: CreationOptional<number>;
  declare origin: CreationOptional<EdgeOrigin>;
  declare isDirected: CreationOptional<number>;
  declare sourceTaskId: CreationOptional<string | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  declare sourceDoc?: NonAttribute<unknown>;
  declare targetDoc?: NonAttribute<unknown>;
  declare kb?: NonAttribute<unknown>;

  public static initModel(sequelize: Sequelize): typeof GraphEdge {
    GraphEdge.init(
      {
        id: {
          type: DataTypes.STRING(48),
          primaryKey: true,
          allowNull: false,
          field: 'id',
        },
        kbId: {
          type: DataTypes.INTEGER,
          allowNull: false,
          field: 'kb_id',
          validate: { min: 1 },
        },
        sourceDocId: {
          type: DataTypes.STRING(48),
          allowNull: false,
          field: 'source_doc_id',
        },
        targetDocId: {
          type: DataTypes.STRING(48),
          allowNull: false,
          field: 'target_doc_id',
        },
        relationType: {
          type: DataTypes.STRING(32),
          allowNull: false,
          field: 'relation_type',
          validate: { isIn: [RELATION_TYPES] },
        },
        relationDesc: {
          type: DataTypes.TEXT,
          allowNull: false,
          defaultValue: '',
          field: 'relation_desc',
        },
        confidence: {
          type: DataTypes.REAL,
          allowNull: false,
          defaultValue: 1,
          field: 'confidence',
          validate: { min: 0, max: 1 },
        },
        origin: {
          type: DataTypes.STRING(16),
          allowNull: false,
          defaultValue: 'ai',
          field: 'origin',
          validate: { isIn: [EDGE_ORIGINS] },
        },
        isDirected: {
          type: DataTypes.INTEGER,
          allowNull: false,
          defaultValue: 1,
          field: 'is_directed',
        },
        sourceTaskId: {
          type: DataTypes.STRING(48),
          allowNull: true,
          defaultValue: null,
          field: 'source_task_id',
        },
        createdAt: { type: DataTypes.DATE, allowNull: false, field: 'created_at' },
        updatedAt: { type: DataTypes.DATE, allowNull: false, field: 'updated_at' },
      },
      {
        sequelize,
        modelName: 'GraphEdge',
        tableName: 'graph_edges',
        timestamps: true,
        underscored: true,
        validate: {
          notSelfLoop() {
            if (this.sourceDocId && this.targetDocId && this.sourceDocId === this.targetDocId) {
              throw new Error('图谱连线不能指向文档自身');
            }
          },
        },
        indexes: [
          { name: 'uq_edge_triplet', unique: true, fields: ['source_doc_id', 'target_doc_id', 'relation_type'] },
          { name: 'idx_edge_kb', fields: ['kb_id'] },
          { name: 'idx_edge_kb_origin', fields: ['kb_id', 'origin'] },
          { name: 'idx_edge_source', fields: ['source_doc_id'] },
          { name: 'idx_edge_target', fields: ['target_doc_id'] },
        ],
      },
    );
    return GraphEdge;
  }

  public static associate(): void {
    const seq = getSequelize();
    const DocumentModel = seq.models['Document'] as ModelStatic<Model> | undefined;
    const KnowledgeBaseModel = seq.models['KnowledgeBase'] as ModelStatic<Model> | undefined;

    if (DocumentModel) {
      GraphEdge.belongsTo(DocumentModel, { foreignKey: 'sourceDocId', targetKey: 'id', as: 'sourceDoc' });
      GraphEdge.belongsTo(DocumentModel, { foreignKey: 'targetDocId', targetKey: 'id', as: 'targetDoc' });
    }
    if (KnowledgeBaseModel) {
      GraphEdge.belongsTo(KnowledgeBaseModel, { foreignKey: 'kbId', targetKey: 'id', as: 'kb' });
    }
  }
}
