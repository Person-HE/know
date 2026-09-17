// src/server/bootstrap/adapters.ts
/**
 * Cross-module adapter factories extracted from bootstrap.ts.
 *
 * These adapters translate one domain's service into the narrow port another
 * domain declares (graph's ITaskService / IRetrievalService / …; draft-profile's
 * chat/embedding ports). Keeping them here removes the god-object feel from
 * bootstrap without moving business logic out of the domain packages.
 */
import type { DocumentService } from '../kb-doc/services/DocumentService';
import type { TaskService } from '../task/services/TaskService';
import type { TaskType } from '../task/types';
import type { AiEngineServices } from '../ai-engine/aiEngineModule';
import type { ITaskService } from '../graph/services/GraphService';
import type {
  IRetrievalService,
  ILLMProviderFactory,
  ITokenEstimator,
} from '../graph/services/RelationExtractService';

/** Ports consumed by installDraftProfileModule. */
export interface DraftChatPort {
  chat(prompt: string): Promise<string>;
  rewriteDocument(content: string, instruction: string): Promise<string>;
}

export interface DraftEmbeddingPort {
  embed(text: string): Promise<string>;
  remove(vectorId: string): void;
}

export interface GraphAdapters {
  taskService: ITaskService;
  retrievalService: IRetrievalService;
  llmProviderFactory: ILLMProviderFactory;
  tokenEstimator: ITokenEstimator;
}

export interface DraftAdapters {
  chatService: DraftChatPort;
  embeddingService: DraftEmbeddingPort;
}

/**
 * Adapt task + doc + ai-engine services into the ports graph declares.
 * Graph must not import task/ai-engine internals directly.
 */
export function createGraphAdapters(deps: {
  taskService: TaskService;
  docService: DocumentService;
  aiEngine: AiEngineServices;
}): GraphAdapters {
  const { taskService, docService, aiEngine } = deps;

  const graphTaskAdapter: ITaskService = {
    async findActiveByKb(kbId, taskType) {
      const unfinished = await taskService.findUnfinishedTasks(kbId);
      const hit = unfinished.find((t) => t.type === taskType);
      return hit ? { id: hit.id } : null;
    },
    async create({ kbId, taskType, priority, payload }) {
      const t = await taskService.createTask({
        type: taskType as TaskType,
        kbId,
        payload: payload as never,
        priority,
      });
      return { id: t.id };
    },
  };

  const graphRetrievalAdapter: IRetrievalService = {
    async findSimilar(docId, topK) {
      const doc = await docService.getByIdOrThrow(docId);
      const query =
        doc.parsedText && doc.parsedText.trim().length > 0
          ? doc.parsedText.slice(0, 2000)
          : doc.name;
      const hits = await aiEngine.retrievalService.findSimilarDocuments({
        query,
        kbId: String(doc.kbId),
        topK,
        // 图谱场景必须抛错而非静默返回 []：召回为空 == 整条链路失效。
        // 若沿用 RAG 的静默降级，任务会标记 completed/100% 却产出 0 条边，
        // 界面只显示「N 节点 / 0 关系」，用户无法区分
        // 「AI 服务不可用」与「这些文档确实没关系」（缺陷：失败静默）。
        throwOnUnavailable: true,
      });
      return hits.map((h: { docId: string; score: number }) => ({ docId: h.docId, score: h.score }));
    },
  };

  const graphLlmFactory: ILLMProviderFactory = {
    create() {
      const provider = aiEngine.providerRegistry.resolveLlm();
      return {
        async chat({ system, user }) {
          const completion = await provider.complete(
            [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
            { temperature: 0.2 },
          );
          return completion.content;
        },
      };
    },
  };

  const graphTokenEstimator: ITokenEstimator = {
    estimate(text) {
      const cjk = (text.match(/[\u4e00-\u9fff\u3400-\u9dbf]/g) ?? []).length;
      return Math.ceil(cjk / 1.5 + (text.length - cjk) / 4);
    },
  };

  return {
    taskService: graphTaskAdapter,
    retrievalService: graphRetrievalAdapter,
    llmProviderFactory: graphLlmFactory,
    tokenEstimator: graphTokenEstimator,
  };
}

/**
 * Adapt ai-engine LLM/embedding services into the ports draft-profile declares.
 */
export function createDraftAdapters(deps: {
  aiEngine: AiEngineServices;
}): DraftAdapters {
  const { aiEngine } = deps;

  const profileLlmChat = async (prompt: string): Promise<string> => {
    const provider = aiEngine.providerRegistry.resolveLlm();
    const completion = await provider.complete([{ role: 'user', content: prompt }]);
    return completion.content;
  };

  const chatService: DraftChatPort = {
    async chat(prompt: string): Promise<string> {
      return profileLlmChat(prompt);
    },
    async rewriteDocument(content: string, instruction: string): Promise<string> {
      const prompt = `请根据以下修改要求对文档内容进行改写，直接输出改写后的完整内容，不要任何解释。\n修改要求：${instruction}\n\n原文内容：\n${content}`;
      return profileLlmChat(prompt);
    },
  };

  const embeddingService: DraftEmbeddingPort = {
    async embed(text: string): Promise<string> {
      return aiEngine.embeddingService.embedRemember(text, {
        kbId: 'profile',
        namespace: 'profile',
      });
    },
    remove(vectorId: string): void {
      // 认知记录删除时同步清理向量（缺陷 P3-1）
      aiEngine.embeddingService.removeRemember(vectorId);
    },
  };

  return { chatService, embeddingService };
}
