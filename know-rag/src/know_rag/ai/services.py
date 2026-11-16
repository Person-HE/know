"""AI 引擎真实服务层：ChunkService / EmbeddingService / RetrievalService。

三个服务都只做编排，实际工作由注入的真实执行体完成（v1 的
``build_chunks`` / ``_embed_texts`` / ``_vec_search`` / ``bm25_search``），
本模块不复制算法、不写假数据。批量与超时参数统一从 config 取。
"""
from __future__ import annotations

import logging
import time
from typing import Any, Callable

from know_rag.ai.provider import ProviderService

_log = logging.getLogger("know_rag.ai.services")


class ChunkService:
    """真实分块：调用后端自己的 build_chunks，返回块数与块列表。"""

    def __init__(self, build_chunks: Callable[[dict], list]):
        self._build = build_chunks

    def chunks(self, docs: dict) -> list:
        return self._build(docs) or []

    def count(self, docs: dict) -> int:
        return len(self.chunks(docs))

    def describe(self, docs: dict) -> dict:
        items = self.chunks(docs)
        return {
            "chunkCount": len(items),
            "totalChars": sum(len(str(c.get("text") or "")) for c in items),
            "docCount": len(docs),
        }


class EmbeddingService:
    """批量嵌入：按 config.embed_batch_size_eff 分批 + 真实重试 + 批间让出 GPU。"""

    def __init__(self, embed_texts: Callable[[list[str]], list[list[float]]],
                 provider: ProviderService | None = None):
        self._embed = embed_texts
        self.provider = provider or ProviderService()
        self.last_call: dict = {}

    def embed(self, texts: list[str]) -> list[list[float]]:
        cfg = self.provider.config
        size = max(1, cfg.embed_batch_size)
        out: list[list[float]] = []
        batches = 0
        for i in range(0, len(texts), size):
            part = texts[i:i + size]
            vecs = self.provider.retry(lambda p=part: self._embed(p), kind="embed")
            if len(vecs) != len(part):
                raise RuntimeError(f"AIF007 嵌入返回条数不符：{len(vecs)} vs {len(part)}")
            out.extend(vecs)
            batches += 1
            if cfg.embed_gap_ms and i + size < len(texts):
                time.sleep(cfg.embed_gap_ms / 1000.0)
        self.last_call = {"texts": len(texts), "batches": batches,
                          "batchSize": size, "vectorDim": len(out[0]) if out else 0}
        return out


class RetrievalService:
    """向量优先 / BM25 诚实回退；top_k 来自 config.top_k1。"""

    def __init__(self, *, vector_search: Callable[..., list],
                 bm25_search: Callable[..., list],
                 build_index: Callable[[list], Any] | None = None,
                 provider: ProviderService | None = None,
                 embed_available: Callable[[], bool] | None = None,
                 top_k: int | None = None):
        self._vector = vector_search
        self._bm25 = bm25_search
        self._build_index = build_index
        self.provider = provider or ProviderService()
        self._embed_available = embed_available or (lambda: False)
        self.top_k = top_k or 5

    def search(self, kb_id: int, query: str, chunks: list,
               *, ensure_index: Callable[[int, list], dict] | None = None) -> tuple[list, dict]:
        """返回 ``(hits, meta)``。meta 如实记录走的档位与回退原因。"""
        if self._embed_available():
            try:
                if ensure_index:
                    ensure_index(kb_id, chunks)
                hits = self._vector(kb_id, query, self.top_k)
                return hits, {"route": "vector",
                              "embedding": self.provider.config.embed_model,
                              "fallbackReason": None}
            except Exception as exc:
                _log.warning("retrieval.vector_failed kb=%s cause=%s", kb_id, str(exc)[:200])
                reason = f"向量检索失败：{exc}"
        else:
            reason = "嵌入服务不可用"
        idx = self._build_index(chunks, kb_id) if self._build_index else chunks
        hits = self._bm25(idx, kb_id, query, top_k=self.top_k)
        return hits, {"route": "bm25-fallback", "embedding": "off",
                      "fallbackReason": reason}


__all__ = ["ChunkService", "EmbeddingService", "RetrievalService"]
