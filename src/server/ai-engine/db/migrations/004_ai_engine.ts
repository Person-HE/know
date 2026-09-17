// src/server/ai-engine/db/migrations/004_ai_engine.ts
import { DataTypes, type QueryInterface } from 'sequelize';

/**
 * 004_ai_engine：ai-engine 两张表（document_chunks / chat_messages）。
 * document_chunks：文档分块，供 embedding 与 RAG 检索。
 * chat_messages：聊天记录，多轮对话上下文持久化。
 */
export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.createTable('document_chunks', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    doc_id: { type: DataTypes.TEXT, allowNull: false },
    kb_id: { type: DataTypes.TEXT, allowNull: false },
    chunk_index: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    text: { type: DataTypes.TEXT, allowNull: false },
    token_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    page_no: { type: DataTypes.INTEGER, allowNull: true, defaultValue: null },
    start_offset: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    end_offset: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    vector_id: { type: DataTypes.TEXT, allowNull: true, defaultValue: null },
    created_at: { type: DataTypes.DATE, allowNull: false },
  });

  await queryInterface.addIndex('document_chunks', ['doc_id', 'chunk_index'], {
    name: 'uq_chunk_doc_index',
    unique: true,
  });
  await queryInterface.addIndex('document_chunks', ['kb_id'], {
    name: 'ix_chunk_kb',
  });

  await queryInterface.createTable('chat_messages', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false },
    kb_id: { type: DataTypes.TEXT, allowNull: false },
    session_id: { type: DataTypes.TEXT, allowNull: false },
    role: { type: DataTypes.STRING(16), allowNull: false },
    content: { type: DataTypes.TEXT, allowNull: false },
    citations: { type: DataTypes.TEXT, allowNull: false, defaultValue: '[]' },
    token_usage: { type: DataTypes.TEXT, allowNull: false, defaultValue: '{}' },
    created_at: { type: DataTypes.DATE, allowNull: false },
  });

  await queryInterface.addIndex('chat_messages', ['session_id', 'created_at'], {
    name: 'ix_chat_session_created',
  });
  await queryInterface.addIndex('chat_messages', ['kb_id', 'created_at'], {
    name: 'ix_chat_kb_created',
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.dropTable('chat_messages');
  await queryInterface.dropTable('document_chunks');
}
