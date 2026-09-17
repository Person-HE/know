// src/server/kb-doc/db/migrations/002_kb.ts
import { DataTypes, type QueryInterface } from 'sequelize';
import { indexesForTable, assertIndexNamesUnique } from '../../constants/indexes';

/**
 * 002_kb：kb-doc 三张表（knowledge_base / document / document_meta）。
 * 索引全部由 constants/indexes.ts 单源驱动；改动索引 → 改常量 + 新增迁移，两侧一致。
 */
export async function up(queryInterface: QueryInterface): Promise<void> {
  assertIndexNamesUnique();

  await queryInterface.createTable('knowledge_base', {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true, allowNull: false },
    name: { type: DataTypes.STRING(50), allowNull: false },
    description: { type: DataTypes.STRING(200), allowNull: true, defaultValue: null },
    is_readonly: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    doc_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await queryInterface.addIndex('knowledge_base', ['name'], {
    name: 'uq_knowledge_base_name',
    unique: true,
  });

  await queryInterface.createTable('document', {
    id: { type: DataTypes.STRING(48), primaryKey: true, allowNull: false },
    kb_id: { type: DataTypes.INTEGER, allowNull: false },
    rel_path: { type: DataTypes.TEXT, allowNull: false },
    name: { type: DataTypes.STRING(512), allowNull: false },
    ext: { type: DataTypes.STRING(16), allowNull: false, defaultValue: '' },
    doc_type: { type: DataTypes.STRING(8), allowNull: false, defaultValue: 'file' },
    size_bytes: { type: DataTypes.BIGINT, allowNull: false, defaultValue: 0 },
    mtime_ms: { type: DataTypes.BIGINT, allowNull: false, defaultValue: 0 },
    sha256: { type: DataTypes.STRING(64), allowNull: true, defaultValue: null },
    status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'pending' },
    parsed_text: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
    page_count: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
    duration_ms: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
    width: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
    height: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
    metadata: { type: DataTypes.TEXT, allowNull: false, defaultValue: '{}' },
    parse_error_code: { type: DataTypes.STRING(8), allowNull: true, defaultValue: null },
    indexed_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });

  await queryInterface.createTable('document_meta', {
    doc_id: { type: DataTypes.STRING(48), primaryKey: true, allowNull: false },
    kb_id: { type: DataTypes.INTEGER, allowNull: false },
    meta_key: { type: DataTypes.STRING(64), primaryKey: true, allowNull: false },
    scope: { type: DataTypes.STRING(8), allowNull: false, defaultValue: 'system' },
    value: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
    file_path: { type: DataTypes.STRING(1024), allowNull: true, defaultValue: null },
    sort_no: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });

  for (const idx of indexesForTable('document')) {
    await queryInterface.addIndex('document', [...idx.columns], {
      name: idx.name,
      unique: idx.unique,
    });
  }
  for (const idx of indexesForTable('document_meta')) {
    await queryInterface.addIndex('document_meta', [...idx.columns], {
      name: idx.name,
      unique: idx.unique,
    });
  }
  for (const idx of indexesForTable('knowledge_base')) {
    await queryInterface.addIndex('knowledge_base', [...idx.columns], {
      name: idx.name,
      unique: idx.unique,
    });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.dropTable('document_meta');
  await queryInterface.dropTable('document');
  await queryInterface.dropTable('knowledge_base');
}