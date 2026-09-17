// src/server/ai-engine/services/DistillService.ts
import {
  BusinessError,
  ExternalFailureError,
  ERROR_CODES,
  childLogger,
  AI_TIMEOUT_MS,
} from '../../common/index';
import type { ProviderRegistry } from '../providers/ProviderRegistry';
import type { DistillResultDto } from '../dto/AiEngineDto';
import type { TokenUsage } from '../types';
import { PromptBuilder } from './PromptBuilder';
import { extractCitations } from './CitationResolver';

const log = childLogger('ai-engine:DistillService');

export interface DistillOptions {
  mode?: 'summary' | 'curator';
  maxChars?: number;
  temperature?: number;
}

/**
 * 蒸馏服务。调用 LLM 为文档生成摘要和策展笔记。
 */
export class DistillService {
  /** 外部可注入的文本获取函数（延迟绑定，由 bootstrap 在 kbDocModule 初始化后设置） */
  public getParsedText: (docId: string) => Promise<string | null>;

  constructor(
    private readonly providerRegistry: ProviderRegistry,
    getParsedText: (docId: string) => Promise<string | null>,
  ) {
    this.getParsedText = getParsedText;
  }

  /**
   * 蒸馏单个文档
   */
  public async distillDocument(
    kbId: string,
    docId: string,
    options?: DistillOptions,
  ): Promise<DistillResultDto> {
    const text = await this.getParsedText(docId);
    if (!text || text.trim().length === 0) {
      throw new BusinessError(ERROR_CODES.AIB003, { docId });
    }

    const mode = options?.mode ?? 'summary';
    const maxChars = options?.maxChars ?? 12000;
    const truncatedText = text.length > maxChars ? text.slice(0, maxChars) : text;

    const provider = this.providerRegistry.resolveLlm(kbId);
    const messages = PromptBuilder.buildDistillPrompt(truncatedText, { mode });

    const startTime = Date.now();
    const completion = await provider.complete(messages, {
      temperature: options?.temperature ?? 0.3,
      timeoutMs: AI_TIMEOUT_MS,
    });
    const elapsedMs = Date.now() - startTime;

    const content = completion.content.trim();
    let summary: string;
    let curatorNote: string;

    if (mode === 'summary') {
      summary = content;
      curatorNote = '';
    } else {
      // Try to parse curator JSON
      try {
        const parsed = JSON.parse(content) as Record<string, unknown>;
        curatorNote = JSON.stringify(parsed, null, 2);
        summary = (parsed.topic as string) ?? content.slice(0, 200);
      } catch {
        curatorNote = content;
        summary = content.slice(0, 200);
      }
    }

    const tokenUsage: TokenUsage = {
      promptTokens: completion.usage.promptTokens,
      completionTokens: completion.usage.completionTokens,
      totalTokens: completion.usage.totalTokens,
      costUsd: null,
    };

    log.info({ docId, kbId, mode, elapsedMs }, '文档蒸馏完成');

    return {
      docId,
      kbId,
      summary,
      curatorNote,
      tokenUsage,
      elapsedMs,
    };
  }

  /**
   * 蒸馏文件夹内的所有文档
   */
  public async distillFolder(
    kbId: string,
    folderRelPath: string,
    options?: DistillOptions & { docIds?: string[] },
  ): Promise<{ processed: number; succeeded: number; failed: number }> {
    const docIds = options?.docIds ?? [];
    let succeeded = 0;
    let failed = 0;

    for (const docId of docIds) {
      try {
        await this.distillDocument(kbId, docId, options);
        succeeded++;
      } catch (err) {
        failed++;
        log.warn({ err, docId, kbId }, '文档蒸馏失败');
      }
    }

    return { processed: docIds.length, succeeded, failed };
  }
}
