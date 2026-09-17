// src/server/draft-profile/db/migrations/007_personal_cognition.ts
import { DataTypes, type QueryInterface } from 'sequelize';

/**
 * 007_personal_cognition：个人认知沉淀增强。
 * 1) 新增 profile_coverage / cognition_topics 两表；
 * 2) cognition_logs 新增 source/category/domain/topic_id/confirmed_at 列与索引。
 */
export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.createTable('profile_coverage', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false, defaultValue: DataTypes.UUIDV4 },
    category: { type: DataTypes.STRING(16), allowNull: false },
    domain: { type: DataTypes.STRING(16), allowNull: false },
    item_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    thinness: { type: DataTypes.FLOAT, allowNull: false, defaultValue: 0 },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await queryInterface.addIndex('profile_coverage', ['category', 'domain'], {
    name: 'uq_profile_coverage_cat_domain',
    unique: true,
  });

  await queryInterface.createTable('cognition_topics', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false, defaultValue: DataTypes.UUIDV4 },
    title: { type: DataTypes.STRING(120), allowNull: false },
    sort_order: { type: DataTypes.TEXT, allowNull: false, defaultValue: '[]' },
    piece_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    status: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'open' },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await queryInterface.addIndex('cognition_topics', ['status'], {
    name: 'idx_cognition_topic_status',
  });

  await queryInterface.addColumn('cognition_logs', 'source', {
    type: DataTypes.STRING(16),
    allowNull: false,
    defaultValue: 'manual',
  });
  await queryInterface.addColumn('cognition_logs', 'category', {
    type: DataTypes.STRING(16),
    allowNull: false,
    defaultValue: 'viewpoint',
  });
  await queryInterface.addColumn('cognition_logs', 'domain', {
    type: DataTypes.STRING(16),
    allowNull: false,
    defaultValue: 'self',
  });
  await queryInterface.addColumn('cognition_logs', 'topic_id', {
    type: DataTypes.UUID,
    allowNull: true,
    defaultValue: null,
  });
  await queryInterface.addColumn('cognition_logs', 'confirmed_at', {
    type: DataTypes.DATE,
    allowNull: true,
    defaultValue: null,
  });
  await queryInterface.addIndex('cognition_logs', ['category', 'domain'], {
    name: 'idx_cognition_cat_domain',
  });
  await queryInterface.addIndex('cognition_logs', ['topic_id'], {
    name: 'idx_cognition_topic',
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.removeIndex('cognition_logs', 'idx_cognition_topic');
  await queryInterface.removeIndex('cognition_logs', 'idx_cognition_cat_domain');
  await queryInterface.removeColumn('cognition_logs', 'confirmed_at');
  await queryInterface.removeColumn('cognition_logs', 'topic_id');
  await queryInterface.removeColumn('cognition_logs', 'domain');
  await queryInterface.removeColumn('cognition_logs', 'category');
  await queryInterface.removeColumn('cognition_logs', 'source');
  await queryInterface.dropTable('cognition_topics');
  await queryInterface.dropTable('profile_coverage');
}