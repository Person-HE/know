// src/server/draft-profile/db/migrations/006_draft_profile.ts
import { DataTypes, type QueryInterface } from 'sequelize';

/**
 * 006_draft_profile：draft-profile 三张表（ai_drafts / user_profiles / cognition_logs）。
 */
export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.createTable('ai_drafts', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false, defaultValue: DataTypes.UUIDV4 },
    kb_id: { type: DataTypes.TEXT, allowNull: false },
    target_doc_id: { type: DataTypes.TEXT, allowNull: false },
    draft_path: { type: DataTypes.TEXT, allowNull: false, unique: true },
    draft_format: { type: DataTypes.STRING(8), allowNull: false, defaultValue: 'md' },
    original_hash: { type: DataTypes.STRING(64), allowNull: false },
    original_path: { type: DataTypes.TEXT, allowNull: false },
    instruction: { type: DataTypes.TEXT, allowNull: false },
    status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'pending' },
    backup_path: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
    manual_action_required: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    confirmed_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
    rejected_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });

  await queryInterface.addIndex('ai_drafts', ['status', 'created_at'], {
    name: 'idx_ai_drafts_status_created',
  });
  await queryInterface.addIndex('ai_drafts', ['kb_id', 'status'], {
    name: 'idx_ai_drafts_kb_status',
  });
  await queryInterface.addIndex('ai_drafts', ['target_doc_id'], {
    name: 'idx_ai_drafts_target_doc',
  });

  await queryInterface.createTable('user_profiles', {
    id: { type: DataTypes.INTEGER, primaryKey: true, allowNull: false },
    tags: { type: DataTypes.TEXT, allowNull: false, defaultValue: '[]' },
    preferences: { type: DataTypes.TEXT, allowNull: false, defaultValue: '{}' },
    onboarding_done: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    onboarding_max_rounds: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 5 },
    onboarding_transcript: { type: DataTypes.TEXT, allowNull: false, defaultValue: '[]' },
    vector_id: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });

  // SQLite 不支持 ALTER TABLE ADD CONSTRAINT；CHECK 约束在 createTable 中通过自定义 SQL 实现
  // 由于 SQLite 版本差异，CHECK 约束通过应用层保证（id 永远 = 1）

  await queryInterface.createTable('cognition_logs', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false, defaultValue: DataTypes.UUIDV4 },
    content: { type: DataTypes.TEXT, allowNull: false },
    ai_extra: { type: DataTypes.TEXT, allowNull: false, defaultValue: '{}' },
    follow_up_rounds: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    follow_up_transcript: { type: DataTypes.TEXT, allowNull: false, defaultValue: '[]' },
    vector_id: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });

  await queryInterface.addIndex('cognition_logs', ['created_at'], {
    name: 'idx_cognition_created',
  });
  await queryInterface.addIndex('cognition_logs', ['follow_up_rounds'], {
    name: 'idx_cognition_followup',
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.dropTable('cognition_logs');
  await queryInterface.dropTable('user_profiles');
  await queryInterface.dropTable('ai_drafts');
}
