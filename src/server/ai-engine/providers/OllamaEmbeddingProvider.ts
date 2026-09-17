// src/server/ai-engine/providers/OllamaEmbeddingProvider.ts
import { childLogger } from '../../common/index';
import type { IEmbeddingProvider, EmbeddingOptions } from './IEmbeddingProvider';
import type { EmbeddingResult } from '../types';
import { l2Normalize } from '../services/vectorMath';

const log = childLogger('ai-engine:OllamaEmbeddingProvider');

/**
 * 本地 embedding provider：通过 Ollama REST API 调用 nomic-embed-text 模型。
 *
 * Ollama 地址默认 http://127.0.0.1:11434，可通过环境变量 KB_OLLAMA_URL 覆盖。
 * 模型默认 nomic-embed-text（768 维），与历史数据兼容。
 *
 * 与 transformers.js 方案的区别：
 * - 不在 Node 进程内加载 ONNX 模型，避免 V8 堆 OOM（transformers.js 加载 768 维模型吃掉 ~4-8GB）
 * - Ollama 作为独立进程管理模型加载与推理，内存隔离
 * - 支持 GPU 加速（Ollama 自动检测 CUDA）
 */
export class OllamaEmbeddingProvider implements IEmbeddingProvider {
  public readonly id = 'local';
  public readonly displayName = 'Ollama nomic-embed-text';
  public readonly isLocal = true;

  private readonly ollamaUrl: string;
  private readonly modelId: string;
  private readonly dimension: number;

  constructor(
    modelId = 'nomic-embed-text',
    dimension = 768,
    ollamaUrl?: string,
  ) {
    this.modelId = modelId;
    this.dimension = dimension;
    this.ollamaUrl = ollamaUrl ?? process.env.KB_OLLAMA_URL ?? 'http://127.0.0.1:11434';
  }

  public async embed(texts: string[], _opts?: EmbeddingOptions): Promise<EmbeddingResult> {
    const t0 = Date.now();
    const inputs = Array.isArray(texts) ? texts : [texts];
    const allVectors: number[][] = [];

    // Ollama /api/embeddings 每次只接受一条 prompt，逐条调用
    for (const text of inputs) {
      const vector = await this.embedSingle(text);
      allVectors.push(l2Normalize(vector));
    }

    const dim = allVectors[0]?.length ?? this.dimension;

    log.info({ count: inputs.length, dim, ms: Date.now() - t0 }, 'Ollama 向量化完成');
    return {
      vectors: allVectors,
      model: this.modelId,
      dim,
      usage: { promptTokens: 0, totalTokens: 0 },
      usageEstimated: true,
    };
  }

  /**
   * 调用 Ollama /api/embeddings 端点获取单条文本的向量。
   * 响应格式：{ embedding: number[] }
   */
  private async embedSingle(text: string): Promise<number[]> {
    const url = `${this.ollamaUrl}/api/embeddings`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: this.modelId, prompt: text }),
      signal: AbortSignal.timeout(60_000),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(
        `Ollama embedding 请求失败: ${res.status} ${res.statusText}${body ? ' — ' + body.slice(0, 200) : ''}`,
      );
    }

    const data = (await res.json()) as { embedding?: number[] };
    if (!data.embedding || !Array.isArray(data.embedding) || data.embedding.length === 0) {
      throw new Error('Ollama embedding 返回空向量，请确认模型已正确加载');
    }

    return data.embedding;
  }

  public getDimension(): number {
    return this.dimension;
  }

  public async healthCheck(): Promise<boolean> {
    try {
      const res = await fetch(`${this.ollamaUrl}/api/tags`, {
        signal: AbortSignal.timeout(3_000),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { models?: Array<{ name: string }> };
      const hasModel = data.models?.some((m) => m.name.startsWith(this.modelId));
      if (!hasModel) {
        log.warn({ modelId: this.modelId }, 'Ollama 运行中但模型未拉取，尝试自动拉取...');
        // 觝发模型拉取（非阻塞，拉取完成前 healthCheck 返回 false）
        void this.pullModel();
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 拉取模型（触发 Ollama 下载 nomic-embed-text 到本地）。
   * 此调用会阻塞直到下载完成。
   */
  public async pullModel(): Promise<void> {
    const url = `${this.ollamaUrl}/api/pull`;
    log.info({ modelId: this.modelId, url }, '开始拉取 Ollama 嵌入模型');
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: this.modelId }),
        signal: AbortSignal.timeout(300_000), // 5 分钟超时
      });
      if (!res.ok) {
        log.error({ status: res.status }, '拉取模型失败');
        return;
      }
      // Ollama pull 返回 NDJSON 流，逐行消费直到完成
      const reader = res.body?.getReader();
      if (!reader) return;
      const decoder = new TextDecoder();
      let done = false;
      while (!done) {
        const { value, done: readerDone } = await reader.read();
        done = readerDone;
        if (value) {
          const chunk = decoder.decode(value, { stream: true });
          const lines = chunk.split('\n').filter(Boolean);
          for (const line of lines) {
            try {
              const obj = JSON.parse(line) as { status?: string };
              if (obj.status) {
                log.info({ status: obj.status }, '模型拉取进度');
              }
            } catch {
              // 跳过不完整的 JSON 行
            }
          }
        }
      }
      log.info({ modelId: this.modelId }, '模型拉取完成');
    } catch (err) {
      log.error({ err }, '拉取模型异常');
    }
  }
}
