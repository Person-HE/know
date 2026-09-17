// src/server/graph/db/migrations/005_graph.ts
import { DataTypes, type QueryInterface } from 'sequelize';

/**
 * 005_graph：图谱连线表 graph_edges。
 * 索引：唯一约束(source_doc_id, target_doc_id, relation_type) + 查询索引。
 */
export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.createTable('graph_edges', {
    id: { type: DataTypes.STRING(48), primaryKey: true, allowNull: false },
    kb_id: { type: DataTypes.INTEGER, allowNull: false },
    source_doc_id: { type: DataTypes.STRING(48), allowNull: false },
    target_doc_id: { type: DataTypes.STRING(48), allowNull: false },
    relation_type: { type: DataTypes.STRING(32), allowNull: false },
    relation_desc: { type: DataTypes.TEXT, allowNull: false, defaultValue: '' },
    confidence: { type: DataTypes.REAL, allowNull: false, defaultValue: 1 },
    origin: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'ai' },
    is_directed: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    source_task_id: { type: DataTypes.STRING(48), allowNull: true, defaultValue: null },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });

  await queryInterface.addIndex('graph_edges', ['source_doc_id', 'target_doc_id', 'relation_type'], {
    name: 'uq_edge_triplet',
    unique: true,
  });

  await queryInterface.addIndex('graph_edges', ['kb_id'], {
    name: 'idx_edge_kb',
  });

  await queryInterface.addIndex('graph_edges', ['kb_id', 'origin'], {
    name: 'idx_edge_kb_origin',
  });

  await queryInterface.addIndex('graph_edges', ['source_doc_id'], {
    name: 'idx_edge_source',
  });

  await queryInterface.addIndex('graph_edges', ['target_doc_id'], {
    name: 'idx_edge_target',
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.dropTable('graph_edges');
}
