// src/server/ai-engine/types/index.ts
export type AIProviderType = 'openai-compat';

export interface LlmCallOptions {
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  stop?: string[];
}

export interface LlmCompletion {
  content: string;
  model: string;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number };
  usageEstimated: boolean;
  finishReason: 'stop' | 'length';
  elapsedMs: number;
}

export interface EmbeddingResult {
  vectors: number[][];
  model: string;
  dim: number;
  usage: { promptTokens: number; totalTokens: number };
  usageEstimated: boolean;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number | null;
}

export const CHUNK_DEFAULTS = {
  maxChunkChars: 1000,
  overlapChars: 200,
} as const;

export type ChatRole = 'user' | 'assistant' | 'system';
