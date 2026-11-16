"""AI 引擎服务层（阶段 5）：Provider / Token / Chunk / Embedding / Retrieval / Cost。

真实执行体由 ``know_rag.api.v1`` 注入，本包不复制算法、不产生模拟数据。
所有超时、重试、批量、并发参数只从 ``know_rag.config`` 读取。
"""
from know_rag.ai.cost import TASK_TYPES, estimate, usage_from_generation
from know_rag.ai.pricing import PRICE_TABLE, compute_cost, price_for
from know_rag.ai.provider import ProviderConfig, ProviderService, RetryableError
from know_rag.ai.services import ChunkService, EmbeddingService, RetrievalService
from know_rag.ai.tokens import TokenCount, TokenCounter

__all__ = [
    "ProviderConfig", "ProviderService", "RetryableError",
    "TokenCount", "TokenCounter",
    "ChunkService", "EmbeddingService", "RetrievalService",
    "PRICE_TABLE", "price_for", "compute_cost",
    "TASK_TYPES", "estimate", "usage_from_generation",
]
