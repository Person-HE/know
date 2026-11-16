"""向量召回单路：query → 单位向量 → vec0 KNN → 按余弦降序的 Hit 列表。

这是整套检索的基线（阶段 2 的全部意义）。它刻意不包含任何阈值判定、去重、融合——
那些是阶段 4/5/6 的对象，每加一层都要重跑一次 `know-rag probe`，
用同一份 20 条 query 的 top5 跟这一层的输出比。
所以这个文件必须「干净到能当对照」：它只做两件事，取向量、取邻居。

失败语义（对应 `retrieval/degrade.py` 的纪律）：本函数**不抛**。
嵌入服务挂了、向量库不可用，都返回 `degraded=True` 的空结果，由问答链路决定怎么兜。
索引链路不用这个函数，它直接调 embedder，那条路径上异常照实往上抛。

`span("retrieval.vector")` 现在就打上，不是等到阶段 8 再回来改业务码：
「分段计时」要能报出「召回 p95」，前提是每个召回出口都留下同名字段的记录。
"""

from __future__ import annotations

import time

import structlog

from know_rag.config import Settings, get_settings
from know_rag.domain.ports import Embedder, VectorStore
from know_rag.domain.types import Hit, RetrievalResult, Source
from know_rag.errors import KnowError
from know_rag.logging import span
from know_rag.retrieval.degrade import (
    DEGRADE_EMBEDDING_UNAVAILABLE,
    DEGRADE_VECTOR_STORE_UNAVAILABLE,
    degraded_result,
)

log = structlog.get_logger("retrieval.vector")


async def vector_recall(
    query: str,
    kb_id: int,
    *,
    store: VectorStore,
    embedder: Embedder,
    k: int | None = None,
    source: Source = "vec_chunks",
    settings: Settings | None = None,
) -> RetrievalResult:
    """单条 query 的向量召回。k 默认取 `top_k1`（阶段 2 用 8 条，给后面的融合留候选）。"""
    s = settings or get_settings()
    top_k = k if k is not None else s.top_k1
    with span("retrieval.vector", kb_id=kb_id, k=top_k, source=str(source)) as rec:
        t0 = time.perf_counter()
        try:
            qv = await embedder.embed([query])
        except KnowError as exc:
            # 只捕本项目的错误码（AIF005/AIF006/AIF007）：它们语义明确是「外部依赖不可用」。
            # 捕 Exception 会把「代码写错了」也降级成空结果，那是把 bug 藏进产品行为里。
            rec["degrade_reason"] = DEGRADE_EMBEDDING_UNAVAILABLE
            rec["cause_code"] = exc.code
            log.warn(
                "retrieval.degraded",
                path="vector",
                reason=DEGRADE_EMBEDDING_UNAVAILABLE,
                code=exc.code,
                kb_id=kb_id,
            )
            return degraded_result(
                DEGRADE_EMBEDDING_UNAVAILABLE,
                embed_ms=round((time.perf_counter() - t0) * 1000, 1),
            )
        embed_ms = round((time.perf_counter() - t0) * 1000, 1)
        if not qv:
            return degraded_result(DEGRADE_EMBEDDING_UNAVAILABLE, embed_ms=embed_ms)

        t1 = time.perf_counter()
        try:
            hits: list[Hit] = store.knn(qv[0], kb_id, top_k, source=source)
        except KnowError as exc:
            rec["degrade_reason"] = DEGRADE_VECTOR_STORE_UNAVAILABLE
            rec["cause_code"] = exc.code
            log.warn(
                "retrieval.degraded",
                path="vector",
                reason=DEGRADE_VECTOR_STORE_UNAVAILABLE,
                code=exc.code,
                kb_id=kb_id,
            )
            return degraded_result(DEGRADE_VECTOR_STORE_UNAVAILABLE, embed_ms=embed_ms)
        search_ms = round((time.perf_counter() - t1) * 1000, 1)

        rec["hits"] = len(hits)
        rec["top_score"] = round(hits[0].score, 4) if hits else None
        total_ms = round(embed_ms + search_ms, 1)
        log.info(
            "retrieval.vector.ok",
            kb_id=kb_id,
            k=top_k,
            hits=len(hits),
            embed_ms=embed_ms,
            search_ms=search_ms,
            top_score=round(hits[0].score, 4) if hits else None,
        )
        return RetrievalResult(
            hits=hits,
            degraded=False,
            degrade_reason=None,
            embed_ms=embed_ms,
            search_ms=search_ms,
            total_ms=total_ms,
        )
