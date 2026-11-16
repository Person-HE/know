"""probe 报表与 gate 判定的离线测试（不碰 Ollama，不碰 vec0）。

这一层最容易写坏的地方是「自己判自己」：render 出一个报表、再让 parse 读回来，
如果两边的列序不一致，人工判定的持久化会静默失效——填了三天的表一次重跑就空了。
所以这里的往返测试是这一模块的主测试，不是补充。
"""

from __future__ import annotations

import pytest

from know_rag.domain.types import Hit
from know_rag.retrieval import baseline as bl


class FakeEmbedder:
    def __init__(self, dim: int = 4, fail: bool = False) -> None:
        self.dim_v = dim
        self.fail = fail
        self.calls = 0

    async def embed(self, texts: list[str]) -> list[list[float]]:
        self.calls += 1
        if self.fail:
            from know_rag.errors import ErrorCode, ExternalFailureError

            raise ExternalFailureError(ErrorCode.AIF005, "嵌入服务不可用", {})
        return [[1.0] + [0.0] * (self.dim_v - 1) for _ in texts]

    def dim(self) -> int:
        return self.dim_v


class FakeStore:
    """第一次返回 order_a，第二次返回 order_b——用来验 gate 2 真的会红。"""

    def __init__(self, first: list[str], second: list[str] | None = None) -> None:
        self._first = first
        self._second = second if second is not None else first
        self.n = 0

    def knn(self, query_vector: list[float], kb_id: int, k: int, *, source: str = "vec_chunks") -> list[Hit]:  # type: ignore[override]
        ids = self._first if self.n % 2 == 0 else self._second
        self.n += 1
        return [
            Hit(
                chunk_id=cid,
                doc_id=cid.rsplit("_", 1)[0],
                kb_id=kb_id,
                text=f"{cid} 的正文，里面有竖线 | 和换行\n第二段",
                score=1.0 - 0.1 * i,
                source="vec_chunks",  # type: ignore[arg-type]
                start_offset=0,
                end_offset=12,
                page_no=None,
            )
            for i, cid in enumerate(ids[:k])
        ]


def _labels(doc_id: str) -> tuple[str, str]:
    return ("L3-工程写作", f"L3-工程写作/demo/{doc_id}.md")


QUERIES = ["向量维度契约", "六爻模型: 准确率怎么算"]


async def _run(store: FakeStore) -> list[bl.ProbeResult]:
    return await bl.run_probe(QUERIES, 1, store=store, embedder=FakeEmbedder(), top_k=2, labels=_labels)  # type: ignore[arg-type]


async def test_run_probe_marks_deterministic_when_two_runs_agree() -> None:
    res = await _run(FakeStore(["a_0", "a_1"]))
    assert len(res) == 2
    assert all(r.deterministic for r in res)
    assert all(r.error is None for r in res)
    assert res[0].rows[0].rank == 1
    assert res[0].rows[0].rel_path.endswith("a.md")


async def test_gate2_fails_when_second_run_differs() -> None:
    """gate 2 必须能红。判不了的 gate 不算 gate。"""
    res = await _run(FakeStore(["a_0", "a_1"], second=["a_1", "a_0"]))
    gates = bl.build_gates(
        res,
        top_k=2,
        normalize_gate=(True, "11 passed"),
        dim_expected=4,
        dim_declared=4,
        vector_count=2,
    )
    g2 = next(g for g in gates if g.name.startswith("gate2"))
    assert g2.status == "未通过"
    assert "0/2" in g2.detail


async def test_probe_error_does_not_abort_the_round() -> None:
    """一条 query 炸（这里是嵌入服务挂）要留下 error 字段，其余照常出报表。"""
    store = FakeStore(["a_0", "a_1"])
    res = await bl.run_probe(
        QUERIES, 1, store=store, embedder=FakeEmbedder(fail=True), top_k=2, labels=_labels  # type: ignore[arg-type]
    )
    assert all(r.error and "ExternalFailureError" in r.error for r in res)


def test_percentiles_uses_nearest_rank_not_interpolation() -> None:
    """p95 报的必须是一次真实请求的值，不能是插出来的小数。"""
    vals = [10.0, 20.0, 30.0, 40.0, 50.0]
    p = bl.percentiles(vals)
    assert p == {"avg": 30.0, "p50": 30.0, "p95": 50.0, "max": 50.0}
    assert bl.percentiles([]) == {"avg": 0.0, "p50": 0.0, "p95": 0.0, "max": 0.0}
    assert bl.percentiles([7.0])["p95"] == 7.0


async def test_gate3_is_undecided_until_every_row_is_judged() -> None:
    """未判定 ≠ 通过。填了一半也只给未判定，部分填写的相关率不能当结论。"""
    res = await _run(FakeStore(["a_0", "a_1"]))
    gates = bl.build_gates(
        res,
        top_k=2,
        normalize_gate=(True, "11 passed"),
        dim_expected=4,
        dim_declared=4,
        vector_count=2,
    )
    g3 = next(g for g in gates if g.name.startswith("gate3"))
    assert g3.status == "未判定"
    assert g3.passed is False and g3.undecided is True

    res[0].rows[0].judgement = bl.JUDGEMENT_RELEVANT
    gates = bl.build_gates(
        res,
        top_k=2,
        normalize_gate=(True, "11 passed"),
        dim_expected=4,
        dim_declared=4,
        vector_count=2,
    )
    assert next(g for g in gates if g.name.startswith("gate3")).status == "未判定"

    for r in res:
        for row in r.rows:
            row.judgement = bl.JUDGEMENT_RELEVANT
    gates = bl.build_gates(
        res,
        top_k=2,
        normalize_gate=(True, "11 passed"),
        dim_expected=4,
        dim_declared=4,
        vector_count=2,
    )
    g3 = next(g for g in gates if g.name.startswith("gate3"))
    assert g3.status == "通过" and "100.0%" in g3.detail


async def test_gate3_fails_below_sixty_percent() -> None:
    res = await _run(FakeStore(["a_0", "a_1"]))
    rows = [row for r in res for row in r.rows]
    assert len(rows) == 4
    for i, row in enumerate(rows):
        row.judgement = bl.JUDGEMENT_RELEVANT if i == 0 else bl.JUDGEMENT_IRRELEVANT
    gates = bl.build_gates(
        res,
        top_k=2,
        normalize_gate=(True, "x"),
        dim_expected=4,
        dim_declared=4,
        vector_count=2,
    )
    g3 = next(g for g in gates if g.name.startswith("gate3"))
    assert g3.status == "未通过"  # 1/4 = 25% < 60%
    judged, good, rate = bl.relevant_rate(res)
    assert (judged, good) == (4, 1) and rate == pytest.approx(0.25)


async def test_gate5_fails_on_dim_drift_and_when_store_is_empty_of_vectors() -> None:
    res = await _run(FakeStore(["a_0"]))
    gates = bl.build_gates(
        res,
        top_k=2,
        normalize_gate=(False, "2 failed"),
        dim_expected=1024,
        dim_declared=768,
        vector_count=0,
    )
    assert next(g for g in gates if g.name.startswith("gate1")).status == "未通过"
    assert next(g for g in gates if g.name.startswith("gate5")).status == "未通过"


async def test_render_then_parse_round_trips_judgements() -> None:
    """列序改了另一边必须当场红，而不是等判定静默丢失。"""
    res = await _run(FakeStore(["a_0", "a_1"]))
    res[0].rows[0].judgement = bl.JUDGEMENT_RELEVANT
    res[1].rows[1].judgement = bl.JUDGEMENT_IRRELEVANT
    gates = bl.build_gates(
        res,
        top_k=2,
        normalize_gate=(True, "x"),
        dim_expected=4,
        dim_declared=4,
        vector_count=2,
    )
    md = bl.render_markdown(
        res, gates, config={"embed_model": "bge-m3"}, top_k=2, queries_path="eval_data/probe_queries.txt"
    )
    parsed = bl.parse_judgements(md)
    assert parsed == {
        ("向量维度契约", 1): bl.JUDGEMENT_RELEVANT,
        # 这条就是「query 里有冒号」的回归哨兵：截断过的键在下一轮匹配不上。
        ("六爻模型: 准确率怎么算", 2): bl.JUDGEMENT_IRRELEVANT,
    }


async def test_snippet_pipes_do_not_break_the_table() -> None:
    """正文里的 | 必须换掉，否则整行列数错、判定填进错的格子。"""
    res = await _run(FakeStore(["a_0"]))
    md = bl.render_markdown(res, [], config={}, top_k=1, queries_path="x")
    # 竖线被替换成 U+2223：原文的 `竖线 | 和` 不许再出现（出现=没转义，表格会被撑破）
    assert "竖线 | 和" not in md
    assert "竖线 ∣ 和" in md
    for line in md.splitlines():
        if line.startswith("| 1 |"):
            assert len([c for c in line.strip().strip("|").split("|")]) == 9
            break
    else:
        pytest.fail("没渲染出命中行")


async def test_merge_judgements_keeps_previous_fill() -> None:
    res = await _run(FakeStore(["a_0", "a_1"]))
    bl.merge_judgements(res, {("向量维度契约", 2): bl.JUDGEMENT_IRRELEVANT})
    assert res[0].rows[1].judgement == bl.JUDGEMENT_IRRELEVANT
    assert res[0].rows[0].judgement == ""
    assert res[1].rows[1].judgement == ""


async def test_merge_ignores_unknown_words() -> None:
    res = await _run(FakeStore(["a_0"]))
    bl.merge_judgements(res, {("向量维度契约", 1): "挺相关"})
    assert res[0].rows[0].judgement == ""


def test_config_snapshot_and_score_formula_appear_in_report() -> None:
    res: list[bl.ProbeResult] = []
    md = bl.render_markdown(
        res,
        [bl.Gate("gate1", "未判定", "x")],
        config={"embed_dim": 1024, "vector_count": 7697, "chunk_count": 7697, "doc_count": 325},
        top_k=5,
        queries_path="eval_data/probe_queries.txt",
    )
    assert "1 - d²/2" in md
    assert "7697" in md
    assert "[?] 未判定｜gate1" in md
    assert "口径修订记录" in md
