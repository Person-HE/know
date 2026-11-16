"""混合检索：向量路与 BM25 路并联，RRF 融合（阶段 4）。

编排纪律：
- 两路**并发**跑（向量路要等嵌入服务，BM25 是纯 CPU），谁快都不拖谁。
- 各路取 `recall_depth` 条再融合（默认 50）：融合是在「候选池」上做的，
  池子太浅会让融合退化成两路 top-k 的交集游戏。
- 最终 top-k 的 Hit.score 是 RRF 分——它**不可**与拒答阈值比较（阈值口径
  建在余弦上），混合路的拒答判定归阶段 5 的精排分数管，这里如实返回。
"""

from __future__ import annotations

import asyncio

from know_rag.domain.ports import Embedder, VectorStore
from know_rag.domain.types import Hit
from know_rag.retrieval.bm25 import Bm25Index
from know_rag.retrieval.rrf import DEFAULT_RRF_K, fuse_rankings

RECALL_DEPTH = 50


class HybridRetriever:
    """与 runner.Retriever 协议同形：search(query, kb_id, k) -> list[Hit]。"""

    def __init__(
        self,
        *,
        store: VectorStore,
        embedder: Embedder,
        bm25: Bm25Index,
        rrf_k: int = DEFAULT_RRF_K,
        recall_depth: int = RECALL_DEPTH,
        user_dict_path: str | None = None,
    ) -> None:
        self._store = store
        self._embedder = embedder
        self._bm25 = bm25
        self._rrf_k = rrf_k
        self._depth = recall_depth
        self._user_dict = user_dict_path

    async def search(self, query: str, kb_id: int, k: int) -> list[Hit]:
        # 向量路：先嵌查询再 KNN；BM25 路：纯 CPU 直接搜
        async def vector_side() -> list[Hit]:
            vectors = await self._embedder.embed([query])
            v = vectors[0]
            return self._store.knn(v, kb_id, self._depth, source="vec_chunks") if v else []

        async def bm25_side() -> list[Hit]:
            return self._bm25.search(query, kb_id, self._depth, user_dict_path=self._user_dict)

        vec_hits, bm25_hits = await asyncio.gather(vector_side(), bm25_side())
        fused = fuse_rankings([vec_hits, bm25_hits], k=self._rrf_k)
        return fused[:k]
