// src/server/common/db/migrations/001_init.ts
import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.createTable('app_settings', {
    key: { type: DataTypes.STRING(64), primaryKey: true, allowNull: false },
    value_enc: { type: DataTypes.TEXT, allowNull: false },
    iv: { type: DataTypes.STRING(16), allowNull: false },
    auth_tag: { type: DataTypes.STRING(24), allowNull: false },
    is_secret: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    value_type: { type: DataTypes.STRING(8), allowNull: false, defaultValue: 'string' },
    description: { type: DataTypes.STRING(200), allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await queryInterface.addIndex('app_settings', ['is_secret'], {
    name: 'idx_app_settings_is_secret',
  });
  await queryInterface.addIndex('app_settings', ['updated_at'], {
    name: 'idx_app_settings_updated_at',
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.dropTable('app_settings');
}
