// src/server/ai-engine/providers/IEmbeddingProvider.ts
import type { EmbeddingResult } from '../types';

export interface EmbeddingOptions {
  model?: string;
  timeoutMs?: number;
}

export interface IEmbeddingProvider {
  readonly id: string;
  readonly displayName: string;
  embed(texts: string[], opts?: EmbeddingOptions): Promise<EmbeddingResult>;
  getDimension(model?: string): number;
  healthCheck(): Promise<boolean>;
}
