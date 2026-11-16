"""eval/answer_eval.py 的验收：A/B 跑批机的口径与 gate 数字怎么算出来的。

全部离线：检索用固定命中（FakeRetriever），模型用 CannedChat 桩。
测的是**统计口径**与**证据链**，不是模型质量——质量列只有真机能产。
"""

from __future__ import annotations

from know_rag.context.budget import KeptChunk
from know_rag.domain.types import Hit
from know_rag.eval.answer_eval import (
    CannedChat,
    AnswerRow,
    _sentences,
    _support_scores,
    aggregate,
    render_comparison,
    retrieve_ids_match,
    run_answer_eval,
)
from know_rag.eval.dataset import GoldEntry


def _entry(qid: str, question: str, *, answerable: bool = True, gold: str = "c1") -> GoldEntry:
    return GoldEntry(
        qid=qid,
        question=question,
        kb_id=1,
        relevant_chunk_ids=[gold] if answerable else [],
        expected_answerable=answerable,
        qtype="不可答" if not answerable else "语义型",
        note="测试用",
    )


def _hit(cid: str, text: str, *, score: float = 0.8) -> Hit:
    return Hit(chunk_id=cid, doc_id=f"doc_{cid}", kb_id=1, text=text, score=score,
               source="bm25")


class FakeRetriever:
    """固定命中：每个问题都返回同样两块（不同 doc，防被 merge 成一块）。"""

    def __init__(self, *, drop_second: bool = False) -> None:
        self._drop = drop_second

    async def search(self, query: str, kb_id: int, k: int) -> list[Hit]:
        hits = [
            _hit("c1", "断点续传机制把任务状态序列化之后落库，重启时从断点继续执行"),
            _hit("c2", "嵌入向量统一用 bge-m3，1024 维，写入前强制 L2 归一化"),
        ]
        return hits if not self._drop else hits[:1]


_TEXT_B1 = "断点续传机制把任务状态序列化之后落库，重启时从断点继续执行"


# ── 逐题记录 ──────────────────────────────────────────────────────────


async def test_row_carries_full_evidence_chain() -> None:
    rows = await run_answer_eval(
        [_entry("q001", "断点续传的状态存在哪里？")],
        retriever=FakeRetriever(),  # type: ignore[arg-type]
        chat=CannedChat(),
        prompt_version=1,
        top_k=5,
    )
    r = rows[0]
    assert r.error is None
    assert r.retrieved_ids == ["c1", "c2"]
    assert r.n_materials == 2
    assert r.citations_raw == [1, 99]  # 桩故意给了越界引用
    assert r.illegal_raw == [99]
    assert r.action == "strip"
    assert r.citations_post == [1]  # 处理后只剩合法引用
    assert r.answerable_pred is True and r.refused is False
    # 回声桩的答案不带内容，支撑分 0 是**诚实的结果**不是 bug——
    # 有内容的支撑分归 test_support_score_copied_sentence_is_one 那条管
    assert r.support_scores == [0.0]


async def test_unanswerable_entry_counts_as_correct_refusal() -> None:
    rows = await run_answer_eval(
        [_entry("u001", "今天天气适合去海边吗？", answerable=False, gold="")],
        retriever=FakeRetriever(),  # type: ignore[arg-type]
        chat=CannedChat(refusals={"天气"}),
        prompt_version=1,
        top_k=5,
    )
    r = rows[0]
    assert r.refused is True and r.answerable_pred is False
    assert r.citations_raw == []  # 拒答不该带引用
    s = aggregate(rows, label="rag_v1")
    assert s.refusal_correct == 1.0
    assert s.over_refusal != s.over_refusal  # 本批没有可答题，误拒率是 nan 不是 0


# ── 聚合口径 ──────────────────────────────────────────────────────────


async def test_aggregate_gate_numbers() -> None:
    entries = [
        _entry("q001", "断点续传的状态存在哪里？"),
        _entry("u001", "今天天气适合去海边吗？", answerable=False, gold=""),
    ]
    rows = await run_answer_eval(
        entries,
        retriever=FakeRetriever(),  # type: ignore[arg-type]
        chat=CannedChat(refusals={"天气"}),
        prompt_version=1,
        top_k=5,
    )
    s = aggregate(rows, label="rag_v1")
    assert s.illegal_rate_raw == 1.0  # 唯一带引用的回答里就有非法引用 → X = 100%
    assert s.illegal_rate_post == 0.0  # strip 之后返回侧结构性为 0
    assert s.stripped_or_refused == 1
    assert s.answers_with_citation == 1
    assert s.errors == 0 and s.n == 2
    assert s.recall5 == 1.0  # c1 在 gold 且排第一
    assert s.repair_rate == 0.0  # 桩不触发修复


async def test_failed_rows_are_counted_not_dropped() -> None:
    class Boom:
        async def search(self, query: str, kb_id: int, k: int) -> list[Hit]:
            raise RuntimeError("嵌入挂了")

    rows = await run_answer_eval(
        [_entry("q001", "断点续传的状态存在哪里？")],
        retriever=Boom(),  # type: ignore[arg-type]
        chat=CannedChat(),
        prompt_version=1,
    )
    assert rows[0].error is not None
    s = aggregate(rows, label="rag_v1")
    assert s.errors == 1 and s.recall5 != s.recall5  # 失败题不进均值（nan）


# ── gate 3 的变量控制 ─────────────────────────────────────────────────


async def test_retrieval_ids_match_same_and_diverged() -> None:
    rows_a = await run_answer_eval(
        [_entry("q001", "断点续传的状态存在哪里？"), _entry("q002", "嵌入用哪个模型？")],
        retriever=FakeRetriever(),  # type: ignore[arg-type]
        chat=CannedChat(),
        prompt_version=1,
    )
    rows_b = await run_answer_eval(
        [_entry("q001", "断点续传的状态存在哪里？"), _entry("q002", "嵌入用哪个模型？")],
        retriever=FakeRetriever(),  # type: ignore[arg-type]
        chat=CannedChat(),
        prompt_version=2,
    )
    assert retrieve_ids_match(rows_a, rows_b) == (True, -1)

    rows_c = await run_answer_eval(
        [_entry("q001", "断点续传的状态存在哪里？"), _entry("q002", "嵌入用哪个模型？")],
        retriever=FakeRetriever(drop_second=True),  # type: ignore[arg-type]
        chat=CannedChat(),
        prompt_version=2,
    )
    ok, first_divergence = retrieve_ids_match(rows_a, rows_c)
    assert ok is False and first_divergence == 0  # 第 1 题就不一致（q001 也少了 c2）


# ── 支撑分 ────────────────────────────────────────────────────────────


def test_support_score_copied_sentence_is_one() -> None:
    kept = [KeptChunk(hit=_hit("c1", _TEXT_B1), text=_TEXT_B1, tokens=20)]
    text = "任务状态序列化之后落库 [1]。完全无关的内容 [1]。"
    scores = _support_scores(text, kept)
    assert scores[0] == 1.0  # 句子就是块原文的子串
    assert scores[1] < 0.2  # 无关句几乎不被支撑
    assert len(scores) == 2


def test_support_score_out_of_range_citation_is_not_scored() -> None:
    kept = [KeptChunk(hit=_hit("c1", _TEXT_B1), text=_TEXT_B1, tokens=20)]
    assert _support_scores("抄原文的话 [7]。", kept) == []  # 非法引用不进支撑统计


def test_sentence_split_keeps_trailing_punctuation() -> None:
    assert _sentences("甲 [1]。乙 [2]；丙") == ["甲 [1]。", "乙 [2]；", "丙"]


# ── 报表 ──────────────────────────────────────────────────────────────


async def test_render_comparison_two_versions_side_by_side() -> None:
    def rows_for(version: int) -> list[AnswerRow]:
        return [
            AnswerRow(qid="q001", question="q", expected_answerable=True,
                      qtype="语义型", retrieved_ids=["c1"], n_materials=2,
                      recall5=1.0, recall10=1.0, citations_raw=[1, 99],
                      illegal_raw=[99], citations_post=[1], action="strip",
                      support_scores=[0.9], attempts=1),
        ]

    s1 = aggregate(rows_for(1), label="rag_v1")
    s2 = aggregate(rows_for(2), label="rag_v2")
    md = render_comparison(
        [s1, s2],
        retrieval_match=(True, -1),
        config={"route": "bm25", "stub": True},
        note="桩模型机制自检",
    )
    assert "| 指标 | rag_v1 | rag_v2 |" in md
    assert "非法引用率（原始输出，gate 2 的 X）" in md
    assert "字面支撑代理" in md  # 限定语必须跟着数字走
    assert "桩模型机制自检" in md
    assert "本批对照作废" not in md


def test_render_comparison_flags_diverged_retrieval() -> None:
    s1 = aggregate([], label="rag_v1")
    s2 = aggregate([], label="rag_v2")
    md = render_comparison([s1, s2], retrieval_match=(False, 3), config={})
    assert "分叉（第 4 题）" in md
