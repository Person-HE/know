// src/server/ai-engine/providers/ProviderRegistry.ts
import { logger } from '../../common/index';
import type { ILlmProvider } from './ILlmProvider';
import type { IEmbeddingProvider } from './IEmbeddingProvider';

const CACHE_TTL_MS = 60_000;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Provider 注册表。管理 LLM 与 Embedding 供应商，支持 kbId 级缓存解析。
 *
 * 设计要点（Feature 1 — 移除 Ollama 依赖）：
 * - LLM 始终走远端 AIAPI（openai-compat），不再有 ollama 供应商。
 * - Embedding 由 `embeddingIdResolver` 动态决定：local=进程内 transformers.js 本地模型，
 *   api=远端 OpenAI 兼容 /v1/embeddings。resolver 读取 `ai.embeddingProvider` 设置。
 */
export class ProviderRegistry {
  private readonly llmProviders = new Map<string, ILlmProvider>();
  private readonly embeddingProviders = new Map<string, IEmbeddingProvider>();
  private llmCache = new Map<string, CacheEntry<ILlmProvider>>();
  private embeddingCache = new Map<string, CacheEntry<IEmbeddingProvider>>();
  private defaultLlmId: string | null = null;
  private defaultEmbeddingId: string | null = null;

  /**
   * Embedding provider 解析器。返回设置中声明的供应商 id（'local' | 'api'）。
   * 默认回退到 'local'（本地模型），与 settingKeys.ts 的 ai.embeddingProvider 默认值一致。
   * 由 aiEngineModule 在装配时注入（读取 ai.embeddingProvider 设置）。
   */
  private embeddingIdResolver: () => Promise<string> = async () => 'local';

  // ── Registration ────────────────────────────────────────────────────────
  public registerLlm(provider: ILlmProvider): void {
    this.llmProviders.set(provider.id, provider);
    if (!this.defaultLlmId) {
      this.defaultLlmId = provider.id;
    }
    logger.debug({ providerId: provider.id }, 'LLM provider registered');
  }

  public registerEmbedding(provider: IEmbeddingProvider): void {
    this.embeddingProviders.set(provider.id, provider);
    if (!this.defaultEmbeddingId) {
      this.defaultEmbeddingId = provider.id;
    }
    logger.debug({ providerId: provider.id }, 'Embedding provider registered');
  }

  // ── Resolution ──────────────────────────────────────────────────────────
  /**
   * Resolve LLM provider for a given kbId (future: per-kb override).
   * Falls back to default provider.
   */
  public resolveLlm(kbId?: string): ILlmProvider {
    const cacheKey = kbId ?? '__default__';
    const cached = this.llmCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const id = this.defaultLlmId;
    if (!id) {
      throw new Error('No LLM provider registered');
    }
    const provider = this.llmProviders.get(id);
    if (!provider) {
      throw new Error(`LLM provider '${id}' not found`);
    }

    this.llmCache.set(cacheKey, { value: provider, expiresAt: Date.now() + CACHE_TTL_MS });
    return provider;
  }

  /**
   * 注入 embedding provider 解析器。caller 负责从设置中读出 ai.embeddingProvider。
   */
  public setEmbeddingIdResolver(resolver: () => Promise<string>): void {
    this.embeddingIdResolver = resolver;
  }

  /**
   * Resolve Embedding provider for a given kbId（异步：需读取设置决定 local / api）。
   * 解析结果按 kbId 缓存 CACHE_TTL_MS。
   */
  public async resolveEmbedding(kbId?: string): Promise<IEmbeddingProvider> {
    const cacheKey = (kbId ?? '__default__') + ':emb';
    const cached = this.embeddingCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const settingId = await this.embeddingIdResolver();
    // 'api' → 远端 OpenAI 兼容 embedding；其余（含默认 'local'）→ 本地模型
    const id = settingId === 'api' ? 'openai-compat' : 'local';

    const provider = this.embeddingProviders.get(id)
      ?? (this.defaultEmbeddingId ? this.embeddingProviders.get(this.defaultEmbeddingId) : undefined);
    if (!provider) {
      throw new Error(`Embedding provider '${id}' not found (available: ${[...this.embeddingProviders.keys()].join(', ')})`);
    }

    this.embeddingCache.set(cacheKey, { value: provider, expiresAt: Date.now() + CACHE_TTL_MS });
    return provider;
  }

  // ── Cache management ────────────────────────────────────────────────────
  public clearCache(): void {
    this.llmCache.clear();
    this.embeddingCache.clear();
  }
}
