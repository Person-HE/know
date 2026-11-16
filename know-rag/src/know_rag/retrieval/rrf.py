"""RRF：倒数排名融合（阶段 4，参考实现，署名：AI 代写——03 手册把它划给本人手写，卡 10）。

**只吃名次，不吃分数**。BM25 的分是无界的（一篇长文档能到 30+），向量的余弦在
[-1,1]——两种尺度直接加权融合没有意义，TS 版 mergeHits 的 0.7/0.3 加权就是栽在
这里。RRF 对每路结果的第 r 名记 1/(k+r)，k 压平头部名次的差距，默认 60 是原论文值，
最优值由 sweep 在自己的数据集上扫出来（卡 29）。

诚实标注残余风险：某一路的 top1 与另一路的第 5 名在 RRF 里可能同分——名次融合
抹掉了「这路有多确定」的信息，这是放弃分数换稳健的代价，阶段 5 的精排补回来。
"""

from __future__ import annotations

from know_rag.domain.types import Hit

DEFAULT_RRF_K = 60


def fuse_rankings(rankings: list[list[Hit]], *, k: int = DEFAULT_RRF_K) -> list[Hit]:
    """把多路已排序的命中融合成一路。

    同一块（chunk_id 相同）出现在多路时：分数相加（这正是 RRF 投票的含义——
    两路都认为它靠前，它就该更靠前），text/kb_id 等字段取先遇到的那份。
    并列分按 chunk_id 决胜负（与 KNN 的确定性纪律一致，tie 由稳定键兜底）。
    """
    if k <= 0:
        raise ValueError("RRF 的 k 必须为正")
    scores: dict[str, float] = {}
    first: dict[str, Hit] = {}
    for ranking in rankings:
        for rank, hit in enumerate(ranking, start=1):
            scores[hit.chunk_id] = scores.get(hit.chunk_id, 0.0) + 1.0 / (k + rank)
            first.setdefault(hit.chunk_id, hit)
    fused = sorted(
        first.values(),
        key=lambda h: (-scores[h.chunk_id], h.chunk_id),
    )
    # 回填融合分：调用方要展示、要报 top1 时看到的是 RRF 分，不是某一路的裸分
    return [
        Hit(
            chunk_id=h.chunk_id,
            doc_id=h.doc_id,
            kb_id=h.kb_id,
            text=h.text,
            score=scores[h.chunk_id],
            source="rrf_fused",
            page_no=h.page_no,
        )
        for h in fused
    ]
