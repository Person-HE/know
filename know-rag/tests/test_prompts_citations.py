"""卡 19 第四步：非法引用必须改变返回内容。

TS 版 `ChatService.ts:74-77` 校验出非法引用只 `log.warn`，脏引用照样给用户——
「有引用样式」和「引用可验证」差的就是这一步。所以本文件的判据是**输出侧的观察**：
非法编号要么从文本里消失，要么整条换成拒答，绝不是「文本原样 + 日志里一行 warn」。
"""

from __future__ import annotations

import math
from types import SimpleNamespace

import pytest

from know_rag.prompts import registry
from know_rag.prompts.citations import (
    CitationReport,
    extract_citation_numbers,
    validate_citations,
)


# ── 抽取 ──────────────────────────────────────────────────────────────


def test_extract_keeps_order_and_duplicates() -> None:
    """重复编号保留：同一块被引三次是「引用密度」信息，去重就丢了
    （阶段 8.5 的 stats 用它判断模型是否在复读某一块）。"""
    text = "结论一 [2]，再证 [1]，还是它 [2]。"
    assert extract_citation_numbers(text) == [2, 1, 2]


def test_extract_ignores_non_numeric_brackets() -> None:
    assert extract_citation_numbers("见 [来源] 与 [12abc] 与 [13]") == [13]


def test_extract_finds_nothing_in_plain_text() -> None:
    assert extract_citation_numbers("没有引用的答案") == []


# ── 全合法：什么都不做，且明确记为 keep ───────────────────────────────


def test_all_legal_is_keep_and_text_untouched() -> None:
    text = "第一 [1]，第二 [2]。"
    r = validate_citations(text, n_materials=3, policy="strip")
    assert isinstance(r, CitationReport)
    assert r.action == "keep"
    assert r.text == text
    assert r.illegal == [] and r.valid == [1, 2]


def test_zero_materials_makes_any_citation_illegal() -> None:
    """本轮没带资料（预算全被挤掉）时模型仍给引用，只能是在编。"""
    r = validate_citations("据资料 [1] 说明问题在配置。", n_materials=0, policy="strip")
    assert r.illegal == [1]
    assert "[1]" not in r.text


# ── strip ─────────────────────────────────────────────────────────────


def test_strip_removes_only_illegal_numbers() -> None:
    text = "合法的一句 [2]，编出来的一句 [7]。"
    r = validate_citations(text, n_materials=5, policy="strip")
    assert r.action == "strip"
    assert r.valid == [2] and r.illegal == [7]
    assert "[7]" not in r.text
    assert "[2]" in r.text  # 合法引用不能被打死——那是把审计能力换成随机删句


def test_strip_cleans_dangling_space_before_punctuation() -> None:
    r = validate_citations("一句 [9] 。下一句 [1]。", n_materials=2, policy="strip")
    assert r.text == "一句。下一句 [1]。"


def test_strip_handles_out_of_range_zero_and_large() -> None:
    r = validate_citations("甲 [0]，乙 [3]，丙 [999]。", n_materials=3, policy="strip")
    assert sorted(r.illegal) == [0, 999]
    assert r.valid == [3]


# ── refuse ────────────────────────────────────────────────────────────


def test_refuse_replaces_whole_answer_with_registered_template() -> None:
    text = "看着对但引用不合法 [8]。"
    r = validate_citations(text, n_materials=3, policy="refuse")
    assert r.action == "refuse"
    assert r.text == registry.get("fallback_refusal").system
    assert text not in r.text  # 脏答案一个字都不留


def test_refuse_policy_does_not_fire_when_all_legal() -> None:
    """严格策略也不该把合法答案打回拒答——否则「不合规率」会假装是 0，
    代价是可用率暴跌，这是另一种静默。"""
    r = validate_citations("都合法 [1] 和 [2]。", n_materials=2, policy="refuse")
    assert r.action == "keep"


# ── 策略来自配置，不写在调用点 ────────────────────────────────────────


def test_policy_default_comes_from_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    from know_rag.prompts import citations

    monkeypatch.setattr(
        citations,
        "get_settings",
        lambda: SimpleNamespace(
            citation_invalid_policy="refuse", citation_missing_policy="keep"
        ),
    )
    r = validate_citations("脏引用 [4]", n_materials=2)
    assert r.action == "refuse"


def test_settings_default_is_strip() -> None:
    """默认值本身是一条产品决策，值得被钉住：私有知识库问答里
    「答案大体能用但出处要干净」优先于「宁可整条撤回」。改这个默认要走
    CHANGELOG，不许顺手。"""
    from know_rag.config import Settings

    assert Settings().citation_invalid_policy == "strip"
    assert Settings().citation_missing_policy == "keep"


# ── 「一条都没引用」：另一种脏法，检测与处置都和越界分开 ──────────────


def test_answer_without_any_citation_is_flagged_but_kept() -> None:
    """2026-10-19 演示采集撞到的就是这条：两条成功回答 citations 全空，
    而响应里没有任何字段说「这答案没依据」。默认 keep（不撤回答案），
    但必须**可见**。"""
    r = validate_citations("配置里改一行就行。", n_materials=3, policy="strip")
    assert r.action == "keep"
    assert r.text == "配置里改一行就行。"
    assert r.valid == []
    assert r.missing is True


def test_strip_to_empty_citation_set_counts_as_missing() -> None:
    """唯一的引用是编出来的 → 剥完就没依据了。既算非法也算缺失，
    此刻对用户成立的问题是「没依据」，不是「编号写错」。"""
    r = validate_citations("全靠 [7] 撑着。", n_materials=3, policy="strip")
    assert r.action == "strip"
    assert r.illegal == [7]
    assert r.missing is True


def test_missing_is_false_when_there_were_no_materials() -> None:
    """没带进材料的拒答不是「有答案没依据」——分母里不许有它，
    否则空召回一多，无引用率会假涨。"""
    r = validate_citations("资料不足，无法回答。", n_materials=0, policy="strip")
    assert r.missing is False


def test_missing_is_false_when_refused_by_invalid_policy() -> None:
    r = validate_citations("编的 [9]。", n_materials=2, policy="refuse")
    assert r.action == "refuse"
    assert r.missing is False


def test_missing_policy_refuse_turns_unverified_answer_into_refusal() -> None:
    """严格档（合规审计式场景）：没依据可查的答案就不该发出去。"""
    r = validate_citations(
        "听着挺像那么回事但没引用。", n_materials=4, policy="strip", missing_policy="refuse"
    )
    assert r.action == "refuse"
    assert r.text == registry.get("fallback_refusal").system
    assert "没引用" not in r.text


def test_missing_policy_keep_leaves_a_good_answer_alone() -> None:
    r = validate_citations(
        "有依据的不用管 [1]。", n_materials=2, policy="strip", missing_policy="refuse"
    )
    assert r.action == "keep"
    assert r.missing is False


# ── 观测面：无引用率的分母 ────────────────────────────────────────────


def test_trace_aggregate_missing_rate_excludes_refused_and_empty_recall() -> None:
    """分母 = 未拒答且有材料。混进拒答与空召回会把率值往没发生的方向稀释，
    那是聚合层最容易撒的谎。"""
    from know_rag.harness.trace import TraceRecord, aggregate

    def rec(**kw: object) -> TraceRecord:
        base: dict[str, object] = {
            "trace_id": "t",
            "ts": "2026-10-19T00:00:00",
            "kb_id": 1,
            "question": "q",
            "route": "bm25",
            "prompt_name": "rag",
            "prompt_version": 1,
            "n_materials": 3,
            "answer": "a",
        }
        base.update(kw)
        return TraceRecord(**base)  # type: ignore[arg-type]

    rows = [
        rec(citation_missing=True),  # 有材料、没拒答、没引用 → 计入分子
        rec(citation_missing=False),  # 有引用 → 计入分母
        rec(refused=True, citation_missing=False),  # 拒答：不进分母
        rec(n_materials=0, refused=True),  # 空召回：不进分母
        rec(error="AIB005"),  # 链路故障：整行不进 ok
    ]
    agg = aggregate(rows)[0]
    assert agg.n == 5 and agg.errors == 1
    assert agg.missing_citation_rate == pytest.approx(0.5)


def test_missing_rate_stays_unknown_for_pre_field_records() -> None:
    """字段上线（2026-10-19）之前写的记录是 None=不知道。不知道不许当 0：
    演示采集那批两条空引用的老记录，若按 False 算会报出 0.000「全部有依据」。"""
    from know_rag.harness.trace import TraceRecord, aggregate, render_stats

    old = TraceRecord(
        trace_id="t-old", ts="2026-10-19T08:05:00", kb_id=2, question="q",
        route="bm25", prompt_name="rag", prompt_version=1, n_materials=3,
        answer="没引用的老答案", citations_post=[],  # 老记录压根没写 citation_missing
    )
    assert old.citation_missing is None
    assert math.isnan(aggregate([old])[0].missing_citation_rate)
    assert "| 无引用回答占比（分母=未拒答且有材料） | — |" in render_stats([old])
