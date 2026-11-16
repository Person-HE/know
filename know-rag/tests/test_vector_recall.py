"""向量召回路径的失败语义测试。

这里锁的是 errors.py 顶部那条纪律的「问答链路」分支：
外部依赖挂了 → 显式降级（degraded=True + reason），绝不抛 500，也绝不和
「真的什么都没召回到」混为一谈。反过来，代码自己的 bug（普通 Exception）必须炸出来，
藏进降级里就是把错误埋进产品行为。
"""

from __future__ import annotations

import pytest

from know_rag.domain.types import Hit
from know_rag.errors import ErrorCode, ExternalFailureError
from know_rag.retrieval import degrade as dg
from know_rag.retrieval.vector import vector_recall


class OkEmbedder:
    async def embed(self, texts: list[str]) -> list[list[float]]:
        return [[1.0, 0.0, 0.0, 0.0]]

    def dim(self) -> int:
        return 4


class FailEmbedder:
    async def embed(self, texts: list[str]) -> list[list[float]]:
        raise ExternalFailureError(ErrorCode.AIF005, "嵌入服务不可用", {})

    def dim(self) -> int:
        return 4


class BugEmbedder:
    async def embed(self, texts: list[str]) -> list[list[float]]:
        raise RuntimeError("index out of range —— 这是代码 bug，不是依赖故障")

    def dim(self) -> int:
        return 4


class OkStore:
    def knn(self, query_vector: list[float], kb_id: int, k: int, *, source: str = "vec_chunks") -> list[Hit]:  # type: ignore[override]
        return [
            Hit(
                chunk_id="doc_a_0",
                doc_id="doc_a",
                kb_id=kb_id,
                text="命中正文",
                score=0.87,
                source="vec_chunks",  # type: ignore[arg-type]
            )
        ]


class FailStore:
    def knn(self, query_vector: list[float], kb_id: int, k: int, *, source: str = "vec_chunks") -> list[Hit]:  # type: ignore[override]
        raise ExternalFailureError(ErrorCode.AIF003, "向量库不可用", {})


async def test_happy_path_returns_hits_with_timings() -> None:
    res = await vector_recall(
        "任何问题", 1, store=OkStore(), embedder=OkEmbedder(), k=3  # type: ignore[arg-type]
    )
    assert not res.degraded
    assert not res.is_empty
    assert res.hits[0].chunk_id == "doc_a_0"
    assert res.embed_ms >= 0 and res.search_ms >= 0
    assert res.total_ms == pytest.approx(res.embed_ms + res.search_ms, abs=0.2)


async def test_embedder_failure_degrades_and_never_raises() -> None:
    res = await vector_recall(
        "任何问题", 1, store=OkStore(), embedder=FailEmbedder(), k=3  # type: ignore[arg-type]
    )
    assert res.degraded is True
    assert res.degrade_reason == dg.DEGRADE_EMBEDDING_UNAVAILABLE
    assert res.is_empty


async def test_store_failure_degrades_with_its_own_reason() -> None:
    """两种故障两种 reason：阶段 8.5 的 stats 靠 reason 区分「谁挂了」。"""
    res = await vector_recall(
        "任何问题", 1, store=FailStore(), embedder=OkEmbedder(), k=3  # type: ignore[arg-type]
    )
    assert res.degraded is True
    assert res.degrade_reason == dg.DEGRADE_VECTOR_STORE_UNAVAILABLE


async def test_code_bugs_are_not_swallowed_into_degradation() -> None:
    with pytest.raises(RuntimeError):
        await vector_recall(
            "任何问题", 1, store=OkStore(), embedder=BugEmbedder(), k=3  # type: ignore[arg-type]
        )


def test_degrade_reasons_are_stable_constants() -> None:
    """reason 是统计口径（stats 按 reason 聚合），改名等于把历史数据作废，先钉住。"""
    assert dg.DEGRADE_EMBEDDING_UNAVAILABLE == "embedding_unavailable"
    assert dg.DEGRADE_VECTOR_STORE_UNAVAILABLE == "vector_store_unavailable"
    r = dg.degraded_result(dg.DEGRADE_EMBEDDING_UNAVAILABLE, embed_ms=1.5, search_ms=0.0)
    assert r.degraded and r.is_empty and r.total_ms == 1.5
