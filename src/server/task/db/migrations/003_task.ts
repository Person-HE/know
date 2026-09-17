// src/server/task/db/migrations/003_task.ts
import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.createTable('tasks', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    type: { type: DataTypes.TEXT, allowNull: false },
    status: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'pending' },
    kb_id: { type: DataTypes.TEXT, allowNull: false },
    priority: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 5 },
    payload: { type: DataTypes.TEXT, allowNull: false, defaultValue: '{}' },
    progress_pct: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    processed: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    total: { type: DataTypes.INTEGER, allowNull: false, defaultValue: -1 },
    current_item: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
    error_code: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
    error_message: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
    checkpoint_path: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
    worker_id: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
    started_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
    finished_at: { type: DataTypes.DATE, allowNull: true, defaultValue: null },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });

  await queryInterface.addIndex('tasks', ['status'], {
    name: 'idx_task_status',
  });
  await queryInterface.addIndex('tasks', ['kb_id'], {
    name: 'idx_task_kb',
  });
  await queryInterface.addIndex('tasks', ['type', 'status'], {
    name: 'idx_task_type_status',
  });
  await queryInterface.addIndex('tasks', ['priority', 'status'], {
    name: 'idx_task_priority_status',
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.dropTable('tasks');
}
