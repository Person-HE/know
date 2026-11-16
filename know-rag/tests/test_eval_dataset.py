"""dataset 校验与 runner 聚合的测试（阶段 3）。

FakeRetriever 让 runner 的测试完全离线：嵌入、KNN、延迟全是假的，
测的是编排与聚合口径，不是检索质量。
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path

import pytest

from know_rag.domain.types import Hit
from know_rag.eval.dataset import GoldEntry, GoldFormatError, load_gold
from know_rag.eval.runner import EvalSummary, QueryEvalRow, run_eval


def _write_gold(tmp_path: Path, rows: list[dict[str, object]]) -> Path:
    p = tmp_path / "gold.jsonl"
    p.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows), encoding="utf-8")
    return p


def _row(**over: object) -> dict[str, object]:
    base: dict[str, object] = {
        "qid": "q001",
        "question": "测试问题",
        "kb_id": 1,
        "relevant_chunk_ids": ["c1"],
        "relevance": {"c1": 2},
        "expected_answerable": True,
        "qtype": "语义型",
        "note": "测试依据",
        "verified": False,
    }
    base.update(over)
    return base


class TestDatasetValidation:
    def test_happy_path(self, tmp_path: Path) -> None:
        p = _write_gold(tmp_path, [_row(), _row(qid="q002", expected_answerable=False,
                                                 relevant_chunk_ids=[], relevance={},
                                                 qtype="不可答")])
        entries = load_gold(p)
        assert [e.qid for e in entries] == ["q001", "q002"]
        assert entries[0].relevance_map == {"c1": 2}

    def test_missing_file_raises(self, tmp_path: Path) -> None:
        with pytest.raises(GoldFormatError):
            load_gold(tmp_path / "nope.jsonl")

    def test_missing_note_rejected(self, tmp_path: Path) -> None:
        p = _write_gold(tmp_path, [_row(note="")])
        with pytest.raises(GoldFormatError, match="note"):
            load_gold(p)

    def test_unanswerable_with_gold_rejected(self, tmp_path: Path) -> None:
        p = _write_gold(tmp_path, [_row(expected_answerable=False)])
        with pytest.raises(GoldFormatError, match="不可答"):
            load_gold(p)

    def test_relevance_key_outside_gold_rejected(self, tmp_path: Path) -> None:
        p = _write_gold(tmp_path, [_row(relevance={"c1": 2, "ghost": 1})])
        with pytest.raises(GoldFormatError, match="relevance"):
            load_gold(p)

    def test_bad_grade_rejected(self, tmp_path: Path) -> None:
        p = _write_gold(tmp_path, [_row(relevance={"c1": 5})])
        with pytest.raises(GoldFormatError, match="1/2"):
            load_gold(p)

    def test_duplicate_qid_rejected(self, tmp_path: Path) -> None:
        p = _write_gold(tmp_path, [_row(), _row()])
        with pytest.raises(GoldFormatError, match="qid 重复"):
            load_gold(p)

    def test_bad_qtype_rejected(self, tmp_path: Path) -> None:
        p = _write_gold(tmp_path, [_row(qtype="玄学型")])
        with pytest.raises(GoldFormatError, match="qtype"):
            load_gold(p)

    def test_answerable_without_gold_rejected(self, tmp_path: Path) -> None:
        p = _write_gold(tmp_path, [_row(relevant_chunk_ids=[])])
        with pytest.raises(GoldFormatError, match="相关块"):
            load_gold(p)


@dataclass
class FakeHit:
    chunk_id: str
    score: float
    text: str = "文本"


class FakeRetriever:
    """按问题前缀查表返回固定名次——名次即 truth，指标算得对不对一眼可判。

    score_map：个别 query 的 top1 分数单独给（拒答判定用它区分「答/拒」）。
    """

    def __init__(
        self,
        table: dict[str, list[str]],
        *,
        top1_score: float = 0.9,
        score_map: dict[str, float] | None = None,
    ) -> None:
        self._table = table
        self._score = top1_score
        self._score_map = score_map or {}

    async def search(self, query: str, kb_id: int, k: int) -> list[Hit]:  # type: ignore[name-defined]
        ids = self._table.get(query, [])[:k]
        score = self._score_map.get(query, self._score)
        return [
            Hit(chunk_id=cid, doc_id="d", kb_id=str(kb_id), text="t", score=score,
                source="vec_chunks")
            for cid in ids
        ]


def _entries() -> list[GoldEntry]:
    return [
        GoldEntry(qid="q1", question="问题一", kb_id=1, relevant_chunk_ids=["a", "b"],
                  relevance={"a": 2, "b": 1}, qtype="术语型", note="n1"),
        GoldEntry(qid="q2", question="问题二", kb_id=1, relevant_chunk_ids=["a"],
                  qtype="口语型", note="n2"),
        GoldEntry(qid="q3", question="问题三", kb_id=1, relevant_chunk_ids=[],
                  expected_answerable=False, qtype="不可答", note="n3"),
        GoldEntry(qid="q4", question="问题四", kb_id=1, relevant_chunk_ids=["x"],
                  qtype="术语型", note="n4"),
    ]


class TestRunEval:
    @pytest.mark.asyncio
    async def test_aggregates_and_refusal(self) -> None:
        table = {
            "问题一": ["b", "a", "c"],       # a、b 都命中，a 排第 2
            "问题二": ["a", "c", "d"],       # 命中第 1
            "问题三": ["zzz", "yyy"],        # 不可答题：无 gold，拒答判定照跑
            "问题四": ["c", "d"],            # 未命中 + top1 分数低 → 拒
        }
        retriever = FakeRetriever(
            table, top1_score=0.9, score_map={"问题四": 0.3, "问题三": 0.3}
        )
        s = await run_eval(_entries(), retriever=retriever, top_k=3, threshold=0.62)
        # q1: recall@5 = 2/2；q2 = 1/1；q4 = 0/1 → 均值 (1 + 1 + 0)/3
        assert s.recall5 == pytest.approx(2 / 3)
        # q1 recall@3 = 2/2, q2 = 1/1, q4 = 0 → 2/3（top_k=3 时 recall@10 口径取全部返回）
        assert s.recall10 == pytest.approx(2 / 3)
        # MRR: q1 首个相关在第 1 名（b 也是相关块）→ 1.0；q2 → 1.0；q4 → 0
        assert s.mrr == pytest.approx((1.0 + 1.0 + 0.0) / 3)
        # 拒答：q4 拒（0.3 < 0.62），q3 无命中也拒 → 拒 2/4
        assert s.refusal == pytest.approx(0.5)
        # 误拒：该答的 3 题里只有 q4 被拒 → 1/3
        assert s.false_refusal == pytest.approx(1 / 3)
        # 不可答题的 recall 不进均值（q3 无 gold 是 nan，被 mean_or_nan 跳过）
        assert s.errors == 0

    @pytest.mark.asyncio
    async def test_by_qtype_split(self) -> None:
        table = {"问题一": ["a"], "问题二": ["a"], "问题四": ["x"]}
        s = await run_eval(_entries(), retriever=FakeRetriever(table), top_k=3)
        assert set(s.by_qtype) == {"术语型", "口语型"}
        assert s.by_qtype["口语型"]["recall@5"] == pytest.approx(1.0)
        assert s.by_qtype["术语型"]["n"] == 2.0

    @pytest.mark.asyncio
    async def test_single_failure_does_not_abort(self) -> None:
        class Boom(FakeRetriever):
            async def search(self, query: str, kb_id: int, k: int) -> list[Hit]:  # type: ignore[name-defined]
                if query == "问题二":
                    raise RuntimeError("boom")
                return await super().search(query, kb_id, k)

        s = await run_eval(
            _entries(),
            retriever=Boom({"问题一": ["a"], "问题四": ["x"]}),  # type: ignore[arg-type]
            top_k=3,
        )
        assert s.errors == 1
        # 失败题不进均值：只剩 q1、q4。q1 相关块 2 个只召回 1 个 → 0.5；q4 → 1.0
        assert s.recall5 == pytest.approx((0.5 + 1.0) / 2)
        row2 = next(r for r in s.rows if r.entry.qid == "q2")
        assert row2.error is not None and "RuntimeError" in row2.error

    @pytest.mark.asyncio
    async def test_latency_nearest_rank(self) -> None:
        s = await run_eval(_entries(), retriever=FakeRetriever({"问题一": ["a"]}), top_k=1)
        # 4 题，p50 = 第 ceil(0.5*4)=2 个（升序），p95 = 第 4 个
        lat = sorted(r.total_ms for r in s.rows if r.error is None)
        assert s.latency["p50"] == pytest.approx(lat[1], abs=1e-9)
        assert s.latency["p95"] == pytest.approx(lat[3], abs=1e-9)
        assert not math.isnan(s.latency["max"])


class TestReportRender:
    @pytest.mark.asyncio
    async def test_render_contains_metrics_and_nan_as_dash(self) -> None:
        from know_rag.eval.report import render_eval_markdown

        s = await run_eval(_entries(), retriever=FakeRetriever({"问题一": ["a"]}), top_k=1)
        md = render_eval_markdown(
            s,
            config={"embed_model": "bge-m3", "embed_dim": 1024},
            gold_path="eval_data/gold.jsonl",
            verified_count=0,
            draft_count=4,
            chunk_chars={"a": 300},
        )
        assert "| recall@5 |" in md
        assert "| MRR |" in md and "| nDCG@10 |" in md
        assert "临时口径" in md  # 拒答阈值必须带口径标注
        assert "草稿" in md and "已核对" in md  # 标注状态逐题可见
        # 不可答题无 gold 的指标列不该出现 0.0%，应是「—」
        assert "—" in md

    @pytest.mark.asyncio
    async def test_render_per_query_marks_hits(self) -> None:
        from know_rag.eval.report import render_eval_markdown

        s = await run_eval(
            _entries(),
            retriever=FakeRetriever({"问题一": ["b", "a"], "问题二": ["a", "c"]}),
            top_k=2,
        )
        md = render_eval_markdown(
            s,
            config={"embed_model": "m", "embed_dim": 1024},
            gold_path="g",
            verified_count=0,
            draft_count=4,
            chunk_chars={},
        )
        q2 = md.split("### q2")[1].split("### q3")[0]
        assert "✓ ·" in q2  # a 相关 ✓、c 无关 ·，按名次排
