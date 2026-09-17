// src/server/ai-engine/services/PromptBuilder.ts
import type { RetrievalHitDto } from '../dto/AiEngineDto';
import type { LlmMessage } from '../providers/ILlmProvider';
import { CHUNK_DEFAULTS } from '../types';

/** 提示词构建器：纯函数，无副作用 */
export class PromptBuilder {
  /**
   * 构建蒸馏提示词
   */
  public static buildDistillPrompt(
    text: string,
    opts: { mode: 'summary' | 'curator' },
  ): LlmMessage[] {
    if (opts.mode === 'summary') {
      return [
        {
          role: 'system',
          content: [
            '你是一个专业的文档分析助手。',
            '请对以下文档内容生成简洁准确的中文摘要。',
            '要求：',
            '1. 摘要不超过 500 字',
            '2. 突出核心观点和关键信息',
            '3. 使用客观的第三人称叙述',
            '4. 不要添加文档中没有的信息',
            '',
            '请直接输出摘要，不要添加任何前缀或解释。',
          ].join('\n'),
        },
        {
          role: 'user',
          content: text,
        },
      ];
    }

    // curator mode
    return [
      {
        role: 'system',
        content: [
          '你是一个专业的知识库策展人。',
          '请对以下文档内容生成策展笔记（curatorNote）。',
          '策展笔记应包含：',
          '1. 文档主题（一句话）',
          '2. 关键知识点（3-5 个要点）',
          '3. 与其他文档可能的关联（如果能推断）',
          '4. 推荐阅读理由（一句话）',
          '',
          '请以如下 JSON 格式输出：',
          '{"topic": "...", "keyPoints": ["...", "..."], "relatedTopics": ["..."], "reason": "..."}',
        ].join('\n'),
      },
      {
        role: 'user',
        content: text,
      },
    ];
  }

  /**
   * 构建 RAG 提示词（含引用）
   */
  public static buildRagPrompt(
    query: string,
    documentHits: RetrievalHitDto[],
    personalHits: RetrievalHitDto[],
    opts: { model: string },
  ): LlmMessage[] {
    const allHits = [...documentHits, ...personalHits];
    const contextParts: string[] = [];

    for (let i = 0; i < allHits.length; i++) {
      const hit = allHits[i];
      const citationId = `cid_${i + 1}`;
      const source = hit.source === 'vec_chunks' ? '文档' : '个人知识';
      const pageHint = hit.pageNo != null ? ` (第${hit.pageNo}页)` : '';
      contextParts.push(
        `[${citationId}] (${source}${pageHint}, docId=${hit.docId}):\n${hit.text}`,
      );
    }

    const systemContent = [
      '你是一个基于知识库的智能问答助手。',
      '请根据以下参考资料回答用户的问题。',
      '',
      '## 引用规则',
      '- 回答中引用参考资料时，使用 [[cid:xxx]] 格式标记，例如 [[cid:1]]',
      '- 每个引用必须对应一条参考资料',
      '- 如果参考资料不足以回答问题，请明确告知',
      '- 使用中文回答',
      '',
      '## 参考资料',
      contextParts.join('\n\n'),
    ].join('\n');

    return [
      { role: 'system', content: systemContent },
      { role: 'user', content: query },
    ];
  }

  /**
   * 构建多轮对话重写提示词
   */
  public static buildRewritePrompt(
    history: Array<{ role: 'user' | 'assistant'; content: string }>,
    query: string,
  ): LlmMessage[] {
    const historyText = history
      .map((h) => `${h.role === 'user' ? '用户' : '助手'}：${h.content}`)
      .join('\n');

    return [
      {
        role: 'system',
        content: [
          '你是一个查询重写助手。',
          '给定以下对话历史和当前用户查询，请将当前查询重写为一个独立的、',
          '包含完整上下文的查询，以便于在知识库中检索。',
          '',
          '要求：',
          '1. 重写后的查询应包含对话中的关键上下文',
          '2. 消除代词和指代不明的表述',
          '3. 保持查询的核心意图不变',
          '4. 只输出重写后的查询，不要添加任何解释',
        ].join('\n'),
      },
      {
        role: 'user',
        content: [
          '## 对话历史',
          historyText || '（无历史对话）',
          '',
          '## 当前查询',
          query,
          '',
          '请重写当前查询：',
        ].join('\n'),
      },
    ];
  }
}
