"""召回失败的降级出口（`errors.py` 顶部那条「失败语义纪律」的执行处）。

纪律原文：同一个底层故障在不同链路上必须有不同语义。
    - 问答链路：embedding / 向量库不可用 → 返回 `RetrievalResult(degraded=True, ...)`，
      绝不抛 500。理由：用户问一句就报错，产品不可用。
    - 索引/重建链路：同样的故障 → 必须抛 AIF005/AIF003。理由：静默返回空会让任务
      被标成 completed 却产出 0 条向量，界面上「N 块 / 0 向量」区分不出「服务挂了」和
      「这些文档确实没关系」。

所以 `degraded=True` 与「什么都没召回到」（`is_empty` 且 `degraded=False`）必须是两种可判定的状态，
`reason` 用下面这两个常量而不是散落的字符串——阶段 8.5 的 `stats` 要按 reason 聚合「降级率」，
字符串拼错一次就少统计一类，而拼错的编译器不会报错。
"""

from __future__ import annotations

from know_rag.domain.types import RetrievalResult

DEGRADE_EMBEDDING_UNAVAILABLE = "embedding_unavailable"
DEGRADE_VECTOR_STORE_UNAVAILABLE = "vector_store_unavailable"


def degraded_result(reason: str, *, embed_ms: float = 0.0, search_ms: float = 0.0) -> RetrievalResult:
    """构造一个「显式降级」的空结果。

    注意它和 `RetrievalResult(hits=[])` 的区别只在 `degraded` 一位，
    但正是这一位让下游能决定「无检索直答」还是「如实说没找到」。
    """
    return RetrievalResult(
        hits=[],
        degraded=True,
        degrade_reason=reason,
        embed_ms=embed_ms,
        search_ms=search_ms,
        total_ms=embed_ms + search_ms,
    )
