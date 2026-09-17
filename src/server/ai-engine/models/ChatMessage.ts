// src/server/ai-engine/models/ChatMessage.ts
import {
  DataTypes,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
  type Sequelize,
} from 'sequelize';

const CHAT_ROLES = ['user', 'assistant', 'system'] as const;

/** 聊天消息（不可变：仅有 created_at，无 updated_at） */
export class ChatMessage extends Model<
  InferAttributes<ChatMessage>,
  InferCreationAttributes<ChatMessage>
> {
  declare id: CreationOptional<string>;
  declare kbId: string;
  declare sessionId: string;
  declare role: 'user' | 'assistant' | 'system';
  declare content: string;
  declare citations: CreationOptional<string>;
  declare tokenUsage: CreationOptional<string>;
  declare createdAt: CreationOptional<Date>;

  public static initModel(sequelize: Sequelize): typeof ChatMessage {
    ChatMessage.init(
      {
        id: {
          type: DataTypes.UUID,
          allowNull: false,
          primaryKey: true,
          defaultValue: DataTypes.UUIDV4,
          field: 'id',
        },
        kbId: {
          type: DataTypes.TEXT,
          allowNull: false,
          field: 'kb_id',
        },
        sessionId: {
          type: DataTypes.TEXT,
          allowNull: false,
          field: 'session_id',
        },
        role: {
          type: DataTypes.STRING(16),
          allowNull: false,
          field: 'role',
          validate: { isIn: [CHAT_ROLES] },
        },
        content: {
          type: DataTypes.TEXT,
          allowNull: false,
          field: 'content',
        },
        citations: {
          type: DataTypes.TEXT,
          allowNull: false,
          defaultValue: '[]',
          field: 'citations',
        },
        tokenUsage: {
          type: DataTypes.TEXT,
          allowNull: false,
          defaultValue: '{}',
          field: 'token_usage',
        },
        createdAt: { type: DataTypes.DATE, allowNull: false, field: 'created_at' },
      },
      {
        sequelize,
        modelName: 'ChatMessage',
        tableName: 'chat_messages',
        timestamps: false,
        underscored: true,
        indexes: [
          {
            name: 'ix_chat_session_created',
            fields: ['session_id', 'created_at'],
          },
          {
            name: 'ix_chat_kb_created',
            fields: ['kb_id', 'created_at'],
          },
        ],
      },
    );
    return ChatMessage;
  }

  public static associate(): void {
    // no foreign keys
  }
}
