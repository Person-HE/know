"""metrics.py 的判卷测试（阶段 3 gate 2）。

纪律：每个期望值都是**手算的逐位断言**，不接受「看起来对」。指标函数写错，
后面所有阶段的对照数字全废——这里的每一条红都值得停下来查到底。

手算依据（供他手写版对答案）：
- log2(2)=1.0，log2(3)≈1.5849625007，1/log2(3)≈0.6309297536
- nDCG 手算例见 test_ndcg_hand_computed_with_grades 的注释推导
"""

from __future__ import annotations

import math

import pytest

from know_rag.eval.metrics import (
    CitationStats,
    citation_support,
    extract_cids,
    false_refusal_rate,
    mrr,
    ndcg_at_k,
    recall_at_k,
    refusal_rate,
)

NAN = float("nan")


class TestRecallAtK:
    def test_basic_hit(self) -> None:
        got = recall_at_k(["a", "x", "c", "y", "z"], {"a", "b", "c"}, 5)
        assert got == pytest.approx(2 / 3)

    def test_k_cutoff_excludes(self) -> None:
        # 相关块在第 6 名，k=5 看不到
        got = recall_at_k(["x", "x2", "x3", "x4", "x5", "a"], {"a"}, 5)
        assert got == 0.0

    def test_duplicate_retrieved_counts_once(self) -> None:
        got = recall_at_k(["a", "a", "b"], {"a", "b"}, 3)
        assert got == pytest.approx(1.0)

    def test_empty_gold_is_nan_not_zero(self) -> None:
        assert math.isnan(recall_at_k(["a"], set(), 5))

    def test_empty_retrieved(self) -> None:
        assert recall_at_k([], {"a"}, 5) == 0.0


class TestMrr:
    def test_first_relevant_at_rank3(self) -> None:
        assert mrr(["x", "y", "a"], {"a"}) == pytest.approx(1 / 3)

    def test_first_rank(self) -> None:
        assert mrr(["a", "x"], {"a"}) == 1.0

    def test_miss_is_zero_not_nan(self) -> None:
        # 「跑过了没找到」和「没 gold」是两种失败：前者 0，后者 nan
        assert mrr(["x", "y"], {"a"}) == 0.0

    def test_empty_gold_nan(self) -> None:
        assert math.isnan(mrr(["x"], set()))


class TestNdcg:
    def test_perfect_order_is_one(self) -> None:
        # 检索序 [x(2), y(1)]，理想序同 → DCG 相等 → 1.0
        got = ndcg_at_k(["x", "y"], {"x": 2, "y": 1}, 10)
        assert got == pytest.approx(1.0)

    def test_hand_computed_with_grades(self) -> None:
        # 检索序 [y(1), x(2)]：
        # DCG   = 1/log2(2) + 2/log2(3) = 1 + 1.2618595071 = 2.2618595071
        # IDCG  = 2/log2(2) + 1/log2(3) = 2 + 0.6309297536 = 2.6309297536
        # nDCG  = 2.2618595071 / 2.6309297536 ≈ 0.8597187
        got = ndcg_at_k(["y", "x"], {"x": 2, "y": 1}, 10)
        assert got == pytest.approx(0.8597187, abs=1e-6)

    def test_k_cutoff(self) -> None:
        # k=1 时只有第 1 名计入：[x(2)] 的 DCG=2，IDCG 同 → 1.0
        assert ndcg_at_k(["x", "y"], {"x": 2, "y": 1}, 1) == pytest.approx(1.0)
        # 换成低分块在首位：DCG = 1/log2(2) = 1，IDCG = 2 → 0.5
        assert ndcg_at_k(["y", "x"], {"x": 2, "y": 1}, 1) == pytest.approx(0.5)

    def test_ungraded_retrieved_counts_zero(self) -> None:
        # 检索回来一个 gold 里没有的块，按 0 分参与 DCG（占位但不得分）
        got = ndcg_at_k(["zzz", "x"], {"x": 2}, 2)
        # DCG = 0/log2(2) + 2/log2(3)，IDCG = 2/log2(2) = 2
        assert got == pytest.approx((2 / math.log2(3)) / 2)

    def test_empty_relevance_nan(self) -> None:
        assert math.isnan(ndcg_at_k(["x"], {}, 10))

    def test_all_zero_relevance_nan_not_divzero(self) -> None:
        assert math.isnan(ndcg_at_k(["x"], {"x": 0}, 10))


class TestRefusal:
    def test_false_refusal_rate(self) -> None:
        # 4 题：2 题该答（1 拒 1 答）、2 题不可答（1 拒 1 答）→ 误拒 = 1/2
        got = false_refusal_rate(
            refused=[True, False, True, False], answerable=[True, True, False, False]
        )
        assert got == pytest.approx(0.5)

    def test_no_answerable_is_nan(self) -> None:
        assert math.isnan(false_refusal_rate([True, True], [False, False]))

    def test_length_mismatch_raises(self) -> None:
        with pytest.raises(ValueError):
            false_refusal_rate([True], [False, False])

    def test_refusal_rate(self) -> None:
        assert refusal_rate([True, False, True]) == pytest.approx(2 / 3)
        assert math.isnan(refusal_rate([]))


class TestCitationSupport:
    def test_supported_and_unsupported(self) -> None:
        chunks = {"aabbccdd_1": "断点续传依赖任务状态表，重启后从上次落盘的位置继续。"}
        ans = (
            "断点续传依赖任务状态表，重启后从上次落盘的位置继续 [aabbccdd_1]。"
            "另外今天的天气确实很好。"
        )
        stats = citation_support(ans, chunks)
        # 两句有效句子：第 1 句带引用且 bigram 重合高，第 2 句无引用
        assert stats.coverage == pytest.approx(1 / 2)
        assert stats.support == pytest.approx(1.0)

    def test_wrong_citation_low_support(self) -> None:
        ans = "量子纠缠可以利用超光速通信 [aabbccdd_1]。"
        chunks = {"aabbccdd_1": "断点续传依赖任务状态表。"}
        stats: CitationStats = citation_support(ans, chunks)
        assert stats.coverage == pytest.approx(1.0)
        assert stats.support == 0.0

    def test_empty_answer(self) -> None:
        assert citation_support("", {}).support == 0.0

    def test_citation_coverage_separate_from_support(self) -> None:
        # 全部句子都没引用：coverage 0，support 无分母也是 0，但两者含义不同
        stats = citation_support("一句没有任何引用的话。", {})
        assert stats.coverage == 0.0
        assert stats.support == 0.0


def test_extract_cids_order_and_dedup() -> None:
    s = "先看[aabbccdd_1]再看[eeff0011_2]，回到[aabbccdd_1]。"
    assert extract_cids(s) == ["aabbccdd_1", "eeff0011_2"]


def test_extract_cids_ignores_bare_ids() -> None:
    # 不带方括号的十六进制串不算引用——窄匹配，宁可漏提不误提
    assert extract_cids("裸的 aabbccdd_1 不算") == []
