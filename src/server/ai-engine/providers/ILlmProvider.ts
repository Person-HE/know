// src/server/ai-engine/providers/ILlmProvider.ts
import type { LlmCallOptions, LlmCompletion } from '../types';

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ILlmProvider {
  readonly id: string;
  readonly displayName: string;
  readonly isLocal: boolean;
  complete(messages: LlmMessage[], opts?: LlmCallOptions): Promise<LlmCompletion>;
  stream?(messages: LlmMessage[], opts?: LlmCallOptions): AsyncIterable<string>;
  countTokens?(text: string, model?: string): Promise<number>;
  healthCheck(): Promise<boolean>;
}
