// src/server/ai-engine/providers/OpenAiCompatProvider.ts
import {
  BusinessError,
  ExternalFailureError,
  ERROR_CODES,
  childLogger,
  AI_TIMEOUT_MS,
  SETTING_KEYS,
  type SettingKey,
} from '../../common/index';
import { AppSettingRepository } from '../../common/repositories/AppSettingRepository';
import { SecretStore } from '../../common/crypto/secretStore';
import type { ILlmProvider, LlmMessage } from './ILlmProvider';
import type { IEmbeddingProvider, EmbeddingOptions } from './IEmbeddingProvider';
import type { LlmCallOptions, LlmCompletion, EmbeddingResult } from '../types';

const log = childLogger('ai-engine:OpenAiCompatProvider');

const MAX_RETRIES = 3;
const BASE_RETRY_DELAY_MS = 1000;

interface ChatCompletionsResponse {
  id: string;
  choices: Array<{
    message: { role: string; content: string };
    finish_reason: 'stop' | 'length' | null;
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  model: string;
}

interface EmbeddingsResponse {
  data: Array<{ embedding: number[]; index: number }>;
  model: string;
  usage?: {
    prompt_tokens: number;
    total_tokens: number;
  };
}

/**
 * 规范化 OpenAI 兼容服务的 baseUrl。
 * - 去掉结尾多余斜杠
 * - 去掉结尾已存在的 `/v1`
 *
 * 原因：调用方统一再拼 `/v1/chat/completions` 等路径，若用户配置的 baseUrl
 * 本身已含 `/v1`（如 `https://api.example.com/v1`），会拼出 `/v1/v1/...` 导致 404。
 */
function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
}

export class OpenAiCompatProvider implements ILlmProvider, IEmbeddingProvider {
  public readonly id = 'openai-compat';
  public readonly displayName = 'OpenAI Compatible';
  public readonly isLocal = false;

  private settingRepo: AppSettingRepository;
  private secretStore: SecretStore;
  private _settingRepoReady = false;

  constructor(settingRepo?: AppSettingRepository, secretStore?: SecretStore) {
    this.settingRepo = settingRepo ?? new AppSettingRepository();
    this.secretStore = secretStore ?? new SecretStore(this.settingRepo);
  }

  /** 懒初始化：迁移完成后调用一次，避免启动时 sequelize 未就绪 */
  public initWithRepo(repo: AppSettingRepository): void {
    this.settingRepo = repo;
    this.secretStore = new SecretStore(repo);
    this._settingRepoReady = true;
  }

  // ── Settings ────────────────────────────────────────────────────────────
  private async getBaseUrl(): Promise<string> {
    const val = await this.getSettingValue('ai.baseUrl');
    if (!val) {
      throw new BusinessError(ERROR_CODES.AIB002, { setting: 'ai.baseUrl' });
    }
    return val;
  }

  private async getApiKey(): Promise<string | null> {
    try {
      return await this.secretStore.getSecret('ai.apiKey' as SettingKey);
    } catch {
      return null;
    }
  }

  private async getChatModel(): Promise<string> {
    const val = await this.getSettingValue('ai.chatModel');
    if (!val) {
      throw new BusinessError(ERROR_CODES.AIB002, { setting: 'ai.chatModel' });
    }
    return val;
  }

  private async getEmbeddingModel(): Promise<string> {
    const val = await this.getSettingValue('ai.embeddingModel');
    if (!val) {
      throw new BusinessError(ERROR_CODES.AIB002, { setting: 'ai.embeddingModel' });
    }
    return val;
  }

  /**
   * 向量化独立基础地址。优先 ai.embeddingBaseUrl；未配置则回退 ai.baseUrl。
   * 仅当 ai.embeddingProvider='api' 时生效；embedding 走远端 /v1/embeddings，
   * 而 chat 仍走远端 AIAPI（agnes 等）。本地模型模式不会走到这里。
   */
  private async getEmbeddingBaseUrl(): Promise<string> {
    const val = await this.getSettingValue('ai.embeddingBaseUrl');
    if (val) return val;
    return this.getBaseUrl();
  }

  private async getTimeoutMs(): Promise<number> {
    const raw = await this.getSettingValue('ai.timeoutMs');
    return raw ? Number(raw) : AI_TIMEOUT_MS;
  }

  /**
   * 读取配置明文。
   *
   * 重要：SecretStore.setSecret() 对**所有**配置项无条件加密（含 isSecret=false 的
   * 非敏感项），因此 app_settings.value_enc 列存的一律是密文。读取必须统一走
   * SecretStore.getSecret()——它是系统唯一明文出口。
   *
   * 修复前此处对 isSecret=false 直接返回 setting.valueEnc（原始密文），导致
   * baseUrl/chatModel/embeddingModel 全部取到密文，实际请求 URL 变成
   * `Et7vlLnffYzg9v3f...=/v1/embeddings`，AI 问答链路 100% 失败（AIF003）。
   */
  private async getSettingValue(key: string): Promise<string | null> {
    try {
      return await this.secretStore.getSecret(key as SettingKey);
    } catch {
      return null;
    }
  }

  /** 检查 provider 是否已就绪（迁移完成后应调用 initWithRepo） */
  public isReady(): boolean {
    return this._settingRepoReady;
  }

  /**
   * 读取任意配置明文（经 SecretStore 解密）。
   * 供 ProviderRegistry 的 embeddingIdResolver 读取 ai.embeddingProvider 使用。
   */
  public async readSetting(key: string): Promise<string | null> {
    return this.getSettingValue(key);
  }

  // ── LLM ─────────────────────────────────────────────────────────────────
  public async complete(messages: LlmMessage[], opts?: LlmCallOptions): Promise<LlmCompletion> {
    const baseUrl = await this.getBaseUrl();
    const apiKey = await this.getApiKey();
    const model = await this.getChatModel();
    const timeoutMs = opts?.timeoutMs ?? (await this.getTimeoutMs());

    const body = {
      model,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
      temperature: opts?.temperature ?? 0.7,
      max_tokens: opts?.maxTokens ?? 4096,
      stop: opts?.stop,
    };

    const result = await this.httpRequestWithRetry<ChatCompletionsResponse>(
      `${normalizeBaseUrl(baseUrl)}/v1/chat/completions`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        timeoutMs,
        signal: opts?.signal,
      },
    );

    const choice = result.choices?.[0];
    if (!choice) {
      throw new ExternalFailureError(ERROR_CODES.AIF006, { reason: 'no choices in response' });
    }

    const usage = result.usage;
    const usageEstimated = !usage;
    const promptTokens = usage?.prompt_tokens ?? 0;
    const completionTokens = usage?.completion_tokens ?? 0;

    return {
      content: choice.message.content,
      model: result.model ?? model,
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
      },
      usageEstimated,
      finishReason: choice.finish_reason ?? 'stop',
      elapsedMs: 0, // tracked by caller
    };
  }

  // ── Embedding ───────────────────────────────────────────────────────────
  public async embed(texts: string[], opts?: EmbeddingOptions): Promise<EmbeddingResult> {
    const baseUrl = await this.getEmbeddingBaseUrl();
    const apiKey = await this.getApiKey();
    const model = opts?.model ?? (await this.getEmbeddingModel());
    const timeoutMs = opts?.timeoutMs ?? (await this.getTimeoutMs());

    const result = await this.httpRequestWithRetry<EmbeddingsResponse>(
      `${normalizeBaseUrl(baseUrl)}/v1/embeddings`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({ model, input: texts }),
        timeoutMs,
      },
    );

    const sorted = [...result.data].sort((a, b) => a.index - b.index);
    const vectors = sorted.map((d) => d.embedding);
    const dim = vectors[0]?.length ?? 0;
    const usage = result.usage;
    const usageEstimated = !usage;

    return {
      vectors,
      model: result.model ?? model,
      dim,
      usage: {
        promptTokens: usage?.prompt_tokens ?? 0,
        totalTokens: usage?.total_tokens ?? 0,
      },
      usageEstimated,
    };
  }

  public getDimension(model?: string): number {
    // Common embedding dimensions; runtime embed result.dim is authoritative for vec table sizing
    if (model?.includes('nomic-embed-text')) return 768;
    if (model?.includes('bge')) return 1024;
    if (model?.includes('large')) return 3072;
    if (model?.includes('3')) return 3072;
    return 1536;
  }

  // ── Health ──────────────────────────────────────────────────────────────
  public async healthCheck(): Promise<boolean> {
    try {
      const baseUrl = await this.getBaseUrl();
      const apiKey = await this.getApiKey();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const resp = await fetch(`${normalizeBaseUrl(baseUrl)}/v1/models`, {
          method: 'GET',
          headers: {
            ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
          },
          signal: controller.signal,
        });
        return resp.ok;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return false;
    }
  }

  // ── HTTP helper with retry ──────────────────────────────────────────────
  private async httpRequestWithRetry<T>(
    url: string,
    init: {
      method: string;
      headers: Record<string, string>;
      body: string;
      timeoutMs: number;
      signal?: AbortSignal;
    },
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), init.timeoutMs);

      // Link external signal
      let externalAbort: (() => void) | null = null;
      if (init.signal) {
        if (init.signal.aborted) {
          clearTimeout(timer);
          throw new ExternalFailureError(ERROR_CODES.AIF001, { url });
        }
        externalAbort = () => controller.abort();
        init.signal.addEventListener('abort', externalAbort, { once: true });
      }

      try {
        const resp = await fetch(url, {
          method: init.method,
          headers: init.headers,
          body: init.body,
          signal: controller.signal,
        });

        if (resp.ok) {
          return (await resp.json()) as T;
        }

        const status = resp.status;
        const text = await resp.text().catch(() => '');

        // Timeout (AbortError leads to non-ok, or explicit 504)
        if (status === 504 || controller.signal.aborted) {
          throw new ExternalFailureError(ERROR_CODES.AIF001, {
            url,
            status,
            attempt,
          });
        }

        // 4xx → AIF002 (client/config error, not retried)
        if (status >= 400 && status < 500) {
          throw new ExternalFailureError(ERROR_CODES.AIF002, {
            url,
            status,
            body: text.slice(0, 500),
          });
        }

        // 5xx → retryable
        lastError = new ExternalFailureError(ERROR_CODES.AIF003, {
          url,
          status,
          body: text.slice(0, 500),
          attempt,
        });
      } catch (err) {
        if (err instanceof ExternalFailureError) {
          if (err.code === ERROR_CODES.AIF001 || err.code === ERROR_CODES.AIF002) {
            throw err;
          }
          lastError = err;
        } else if (err instanceof Error && err.name === 'AbortError') {
          throw new ExternalFailureError(ERROR_CODES.AIF001, {
            url,
            timeoutMs: init.timeoutMs,
            attempt,
          });
        } else {
          lastError = new ExternalFailureError(ERROR_CODES.AIF003, {
            url,
            originalName: err instanceof Error ? err.name : 'unknown',
            attempt,
          });
        }
      } finally {
        clearTimeout(timer);
        if (externalAbort) {
          init.signal?.removeEventListener('abort', externalAbort);
        }
      }

      // Exponential backoff before retry
      if (attempt < MAX_RETRIES - 1) {
        const delay = BASE_RETRY_DELAY_MS * Math.pow(2, attempt);
        log.warn({ url, attempt, delay }, 'HTTP request failed, retrying');
        await sleep(delay);
      }
    }

    throw lastError ?? new ExternalFailureError(ERROR_CODES.AIF003, { url });
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
