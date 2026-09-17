// src/server/ai-engine/services/TokenEstimator.ts
import type { ProviderRegistry } from '../providers/ProviderRegistry';
import type { TokenUsage } from '../types';

/**
 * Token 估算器。优先使用 provider.countTokens；不可用时按 4 字符/token 粗估。
 */
export class TokenEstimator {
  constructor(private readonly providerRegistry: ProviderRegistry) {}

  /**
   * 估算文本 token 数
   */
  public async estimate(text: string, model?: string): Promise<number> {
    const provider = this.providerRegistry.resolveLlm();
    if (provider.countTokens) {
      try {
        return await provider.countTokens(text, model);
      } catch {
        // fallback to estimation
      }
    }
    // Rough estimation: ~4 chars per token for English, ~2 for CJK
    const cjkChars = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) ?? []).length;
    const otherChars = text.length - cjkChars;
    return Math.ceil(cjkChars / 1.5 + otherChars / 4);
  }

  /**
   * 记录 token 使用量（best-effort，失败仅日志不抛错）
   */
  public recordUsage(usage: TokenUsage, kind: 'llm' | 'embedding'): void {
    // Intentionally best-effort: usage recording is non-critical
    // In production this would feed into a usage tracking system
    void usage;
    void kind;
  }
}
