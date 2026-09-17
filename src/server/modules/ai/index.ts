// src/server/modules/ai/index.ts
/**
 * ai module façade — LLM/embedding providers, chunk/retrieval/chat/distill.
 */
export {
  installAiEngineModule,
  type AiEngineServices,
  type AiEngineModuleResult,
} from '../../ai-engine/aiEngineModule';
