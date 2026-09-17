// src/server/task/models/Task.ts
import {
  DataTypes,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
  type Sequelize,
} from 'sequelize';
import { TASK_TYPES, TASK_STATUSES, type TaskType, type TaskStatus } from '../types';

export class Task extends Model<
  InferAttributes<Task>,
  InferCreationAttributes<Task>
> {
  declare id: CreationOptional<string>;
  declare type: TaskType;
  declare status: CreationOptional<TaskStatus>;
  declare kbId: string;
  declare priority: CreationOptional<number>;
  declare payload: Record<string, unknown>;
  declare progressPct: CreationOptional<number>;
  declare processed: CreationOptional<number>;
  declare total: CreationOptional<number>;
  declare currentItem: CreationOptional<string | null>;
  declare errorCode: CreationOptional<string | null>;
  declare errorMessage: CreationOptional<string | null>;
  declare checkpointPath: CreationOptional<string | null>;
  declare workerId: CreationOptional<string | null>;
  declare startedAt: CreationOptional<Date | null>;
  declare finishedAt: CreationOptional<Date | null>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;

  public static initModel(sequelize: Sequelize): typeof Task {
    Task.init(
      {
        id: {
          type: DataTypes.UUID,
          allowNull: false,
          primaryKey: true,
          defaultValue: DataTypes.UUIDV4,
          field: 'id',
        },
        type: {
          type: DataTypes.TEXT,
          allowNull: false,
          field: 'type',
          validate: { isIn: [TASK_TYPES] },
        },
        status: {
          type: DataTypes.TEXT,
          allowNull: false,
          defaultValue: 'pending',
          field: 'status',
          validate: { isIn: [TASK_STATUSES] },
        },
        kbId: {
          type: DataTypes.TEXT,
          allowNull: false,
          field: 'kb_id',
        },
        priority: {
          type: DataTypes.INTEGER,
          allowNull: false,
          defaultValue: 5,
          field: 'priority',
          validate: { min: 0, max: 9 },
        },
        payload: {
          type: DataTypes.TEXT,
          allowNull: false,
          defaultValue: '{}',
          field: 'payload',
          get(): Record<string, unknown> {
            const raw = this.getDataValue('payload') as unknown as string | null;
            if (!raw) return {};
            try {
              return JSON.parse(raw) as Record<string, unknown>;
            } catch {
              return {};
            }
          },
          set(value: Record<string, unknown>): void {
            this.setDataValue('payload', JSON.stringify(value ?? {}) as unknown as Record<string, unknown>);
          },
        },
        progressPct: {
          type: DataTypes.INTEGER,
          allowNull: false,
          defaultValue: 0,
          field: 'progress_pct',
          validate: { min: 0, max: 100 },
        },
        processed: {
          type: DataTypes.INTEGER,
          allowNull: false,
          defaultValue: 0,
          field: 'processed',
          validate: { min: 0 },
        },
        total: {
          type: DataTypes.INTEGER,
          allowNull: false,
          defaultValue: -1,
          field: 'total',
        },
        currentItem: {
          type: DataTypes.TEXT,
          allowNull: true,
          defaultValue: null,
          field: 'current_item',
        },
        errorCode: {
          type: DataTypes.TEXT,
          allowNull: true,
          defaultValue: null,
          field: 'error_code',
        },
        errorMessage: {
          type: DataTypes.TEXT,
          allowNull: true,
          defaultValue: null,
          field: 'error_message',
        },
        checkpointPath: {
          type: DataTypes.TEXT,
          allowNull: true,
          defaultValue: null,
          field: 'checkpoint_path',
        },
        workerId: {
          type: DataTypes.TEXT,
          allowNull: true,
          defaultValue: null,
          field: 'worker_id',
        },
        startedAt: {
          type: DataTypes.DATE,
          allowNull: true,
          defaultValue: null,
          field: 'started_at',
        },
        finishedAt: {
          type: DataTypes.DATE,
          allowNull: true,
          defaultValue: null,
          field: 'finished_at',
        },
        createdAt: { type: DataTypes.DATE, allowNull: false, field: 'created_at' },
        updatedAt: { type: DataTypes.DATE, allowNull: false, field: 'updated_at' },
      },
      {
        sequelize,
        modelName: 'Task',
        tableName: 'tasks',
        timestamps: true,
        underscored: true,
        indexes: [
          { name: 'idx_task_status', fields: ['status'] },
          { name: 'idx_task_kb', fields: ['kb_id'] },
          { name: 'idx_task_type_status', fields: ['type', 'status'] },
          { name: 'idx_task_priority_status', fields: ['priority', 'status'] },
        ],
      },
    );
    return Task;
  }

  public static associate(): void {
    // 无外键关联
  }
}
