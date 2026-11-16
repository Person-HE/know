"""阶段 4 的判卷测试：RRF / BM25 / 混合编排（参考实现的靶子，他手写版用同一套判绿）。"""

from __future__ import annotations

from typing import Any

import pytest

from know_rag.domain.types import Hit
from know_rag.retrieval.bm25 import Bm25Index, tokenize
from know_rag.retrieval.hybrid import HybridRetriever
from know_rag.retrieval.rrf import fuse_rankings


def _hit(cid: str, score: float, *, text: str = "文本", source: str = "vec_chunks") -> Hit:
    return Hit(
        chunk_id=cid, doc_id="d", kb_id=1, text=text, score=score, source=source  # type: ignore[arg-type]
    )


class TestFuseRankings:
    def test_two_routes_vote(self) -> None:
        a = [_hit("x", 0.9), _hit("y", 0.8)]
        b = [_hit("y", 12.3), _hit("z", 9.0)]
        fused = fuse_rankings([a, b])
        ids = [h.chunk_id for h in fused]
        # y 两路都第 1（1/61+1/61），x 第 2+未中，z 未中+第 2
        assert ids[0] == "y"
        assert ids.index("x") < ids.index("z")

    def test_scores_are_rank_only(self) -> None:
        # 分数本身不影响结果：只看名次。两路的分数对调，融合序不变
        a1 = [_hit("x", 0.9), _hit("y", 0.1)]
        a2 = [_hit("x", 0.1), _hit("y", 0.9)]
        assert [h.chunk_id for h in fuse_rankings([a1, a1])] == [
            h.chunk_id for h in fuse_rankings([a2, a2])
        ]

    def test_scale_invariance_bm25_times_1000(self) -> None:
        """gate 3：BM25 分数整体乘 1000，RRF 结果一个名次都不许动——
        证明融合真的只吃名次不吃分数。"""
        vec = [_hit("v1", 0.8), _hit("v2", 0.7), _hit("v3", 0.6)]
        bm25 = [_hit("b1", 23.7), _hit("b2", 11.2), _hit("v2", 4.5), _hit("b3", 1.0)]
        base = fuse_rankings([vec, bm25])
        scaled_hits = [_hit(h.chunk_id, h.score * 1000, source=h.source) for h in bm25]
        scaled = fuse_rankings([vec, scaled_hits])
        assert [h.chunk_id for h in base] == [h.chunk_id for h in scaled]

    def test_tie_broken_by_chunk_id(self) -> None:
        # 两块名次完全对称 → RRF 同分 → chunk_id 定序（确定性纪律）
        a = [_hit("aaa", 0.9)]
        b = [_hit("bbb", 9.9)]
        fused = fuse_rankings([a, b])
        assert [h.chunk_id for h in fused] == ["aaa", "bbb"]

    def test_fused_score_is_rrf_sum(self) -> None:
        fused = fuse_rankings([[_hit("x", 0.9)], [_hit("x", 5.0)]])
        assert fused[0].score == pytest.approx(2 * 1 / 61)  # k=60 默认

    def test_bad_k_raises(self) -> None:
        with pytest.raises(ValueError):
            fuse_rankings([[_hit("x", 1.0)]], k=0)

    def test_source_label(self) -> None:
        assert fuse_rankings([[_hit("x", 1.0)]])[0].source == "rrf_fused"


class TestTokenize:
    def test_ascii_terms_stay_whole(self) -> None:
        toks = tokenize("AIF005 报错时检查 bge-m3 的 sqlite-vec 版本")
        assert "aif005" in toks
        assert "bge-m3" in toks
        assert "sqlite-vec" in toks

    def test_domain_word_intact_with_user_dict(self, tmp_path: Any) -> None:
        d = tmp_path / "user_dict.txt"
        d.write_text("向量库\n多智能体\n", encoding="utf-8")
        toks = tokenize("向量库检索与多智能体", user_dict_path=str(d))
        assert "向量库" in toks
        assert "多智能体" in toks

    def test_punctuation_dropped(self) -> None:
        toks = tokenize("你好，世界！hello。")
        assert all(t not in {"，", "！", "。"} for t in toks)

    def test_deterministic(self) -> None:
        assert tokenize("断点续传任务状态表") == tokenize("断点续传任务状态表")


class TestBm25Index:
    def _corpus(self) -> list[Hit]:
        return [
            _hit("c1", 0.0, text="断点续传依赖任务状态表，任务中断后从落盘位置继续。"),
            _hit("c2", 0.0, text="量子纠缠与超光速通信的物理学讨论。"),
            _hit("c3", 0.0, text="AIF005 表示嵌入服务不可用，检查 Ollama 是否常驻。",
                 source="bm25"),
        ]

    def test_term_hit_ranks_first(self) -> None:
        idx = Bm25Index().build(self._corpus())
        got = idx.search("AIF005 是什么意思", kb_id=1, k=3)
        assert got[0].chunk_id == "c3"
        assert got[0].source == "bm25"

    def test_kb_filter(self) -> None:
        hits = [_hit("c1", 0.0, text="断点续传说明")]
        hits.append(Hit(chunk_id="c9", doc_id="d9", kb_id=2, text="断点续传 elsewhere",
                        score=0.0, source="bm25"))
        idx = Bm25Index().build(hits)
        got = idx.search("断点续传", kb_id=2, k=5)
        assert [h.chunk_id for h in got] == ["c9"]

    def test_no_hit_returns_empty(self) -> None:
        # 单字中文会正常匹配（「不」能打中「不可用」），所以用一定不存在的 ASCII 串
        idx = Bm25Index().build(self._corpus())
        assert idx.search("zzzquartz999 查无此词", kb_id=1, k=3) == []

    def test_idf_downweights_common_terms(self) -> None:
        # 出现在 2 篇里的词 idf 必须低于只出现在 1 篇里的词
        hits = [
            _hit("d1", 0.0, text="断点续传 断点续传 常见词"),
            _hit("d2", 0.0, text="断点续传 其他"),
            _hit("d3", 0.0, text="孤立词"),
        ]
        idx = Bm25Index().build(hits)
        assert idx._idf["孤立"] > idx._idf["断点续传"]

    def test_longer_doc_penalized(self) -> None:
        # 同一相关性下，长文档因长度归一化被压分（b 参数的职责）
        short = _hit("s", 0.0, text="量子纠缠讨论。")
        long_text = "量子纠缠讨论。" + "填充内容。 " * 60
        long = _hit("l", 0.0, text=long_text)
        idx = Bm25Index().build([short, long])
        got = idx.search("量子纠缠", kb_id=1, k=2)
        assert got[0].chunk_id == "s"

    def test_empty_index_search(self) -> None:
        assert Bm25Index().search("任何", kb_id=1, k=3) == []


class _FakeStore:
    def __init__(self, hits: list[Hit]) -> None:
        self._hits = hits

    def knn(
        self, query_vector: Any, kb_id: int, k: int, *, source: str = "vec_chunks"
    ) -> list[Hit]:
        return self._hits[:k]


class _FakeEmbedder:
    async def embed(self, texts: list[str]) -> list[list[float] | None]:
        return [[0.1] * 4 for _ in texts]

    def dim(self) -> int:
        return 4


class TestHybrid:
    @pytest.mark.asyncio
    async def test_fusion_of_two_sides(self) -> None:
        vec = [_hit("v1", 0.9), _hit("both", 0.8), _hit("v2", 0.7)]
        bm = [_hit("b1", 20.0), _hit("both", 8.0), _hit("b2", 2.0)]
        bm_idx = Bm25Index()
        bm_idx.search = lambda *a, **kw: bm  # type: ignore[method-assign]
        r = HybridRetriever(store=_FakeStore(vec), embedder=_FakeEmbedder(), bm25=bm_idx)
        got = await r.search("问题", 1, 3)
        # both 两路都命中应排第一
        assert got[0].chunk_id == "both"
        assert got[0].source == "rrf_fused"
        assert len(got) == 3

    @pytest.mark.asyncio
    async def test_top_k_cut(self) -> None:
        vec = [_hit(f"v{i}", 0.9 - i * 0.01) for i in range(10)]
        bm_idx = Bm25Index()
        bm_idx.search = lambda *a, **kw: []  # type: ignore[method-assign]
        r = HybridRetriever(store=_FakeStore(vec), embedder=_FakeEmbedder(), bm25=bm_idx)
        got = await r.search("问题", 1, 5)
        assert len(got) == 5
