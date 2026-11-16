"""卡 14：预算算术与装箱规则。

测试里全部注入 `counter=len`（按字符计），把 token 语义隔离到卡 13 的测试去——
这里要验的是**分配算术**，别让尺子精度干扰装箱判定；边界才能钉死。
"""

from __future__ import annotations

import pytest

from know_rag.config import Settings
from know_rag.context.budget import Budget, pack, truncate_to_tokens
from know_rag.domain.types import Hit


def _hit(cid: str, text: str) -> Hit:
    return Hit(chunk_id=cid, doc_id="d1", kb_id=1, text=text, score=0.5, source="vec_chunks")


# ── Budget：分配算术 ──────────────────────────────────────────────────


def test_default_settings_leave_positive_chunk_budget() -> None:
    b = Budget.from_settings(Settings())
    # 8000 - 1200 - 300 - 600 - 800 - 1200 = 3900
    assert b.for_chunks == 3900


def test_over_allocation_raises_instead_of_silently_zero() -> None:
    # 窗口 3000 装不下默认预留合计 4100：必须炸在分配层（见 budget.py for_chunks 注释）
    b = Budget(window_tokens=3000, output_reserve=1200, tool_schema=300,
               system=600, memory=800, history=1200)
    with pytest.raises(ValueError, match="超出窗口"):
        _ = b.for_chunks


def test_trace_dict_carries_for_chunks() -> None:
    b = Budget(window_tokens=4000, output_reserve=800, tool_schema=200,
               system=600, memory=400, history=600)
    assert b.as_trace_dict()["for_chunks"] == 1400


# ── truncate_to_tokens：最长合规前缀 ──────────────────────────────────


def test_truncate_returns_whole_when_fits() -> None:
    assert truncate_to_tokens("abc", 5, counter=len) == "abc"


def test_truncate_gives_longest_compliant_prefix() -> None:
    out = truncate_to_tokens("x" * 100, 30, counter=len)
    assert out == "x" * 30


def test_truncate_never_exceeds_even_with_jumpy_counter() -> None:
    # counter 非线性（每字符吃 10）：比例砍会错，二分必须兜住
    def counter(t: str) -> int:
        return len(t) * 10

    assert truncate_to_tokens("abcdef", 25, counter=counter) == "ab"
    assert truncate_to_tokens("abcdef", 5, counter=counter) == ""
    assert truncate_to_tokens("abcdef", 0, counter=counter) == ""


# ── pack：装箱三规则 ──────────────────────────────────────────────────


def test_pack_keeps_all_when_fits() -> None:
    hits = [_hit(f"c{i}", "x" * 10) for i in range(3)]
    r = pack(hits, limit_tokens=30, tail_min_tokens=4, counter=len)
    assert [k.hit.chunk_id for k in r.kept] == ["c0", "c1", "c2"]
    assert not r.dropped and r.used_tokens == 30


def test_pack_takes_half_block_only_when_remaining_reaches_tail_min() -> None:
    hits = [_hit("a", "x" * 10), _hit("b", "x" * 10), _hit("c", "x" * 10)]
    # 剩 5 ≥ tail_min=4：收半个 c（截到 5 字符）
    r = pack(hits, limit_tokens=25, tail_min_tokens=4, counter=len)
    assert len(r.kept) == 3
    assert r.kept[-1].truncated and len(r.kept[-1].text) == 5
    # 剩 3 < tail_min=4：整块收尾，c 进 dropped
    r2 = pack(hits, limit_tokens=23, tail_min_tokens=4, counter=len)
    assert len(r2.kept) == 2
    assert [h.chunk_id for h in r2.dropped] == ["c"]


def test_half_block_is_the_end_lower_scores_do_not_squeeze_in() -> None:
    # 卡 14 的「半块是终点」：big 被截成 8 字符后，只有 2 字符的 small 也塞不进了
    hits = [_hit("big", "x" * 10), _hit("small", "yy")]
    r = pack(hits, limit_tokens=8, tail_min_tokens=3, counter=len)
    assert [k.hit.chunk_id for k in r.kept] == ["big"]
    assert r.kept[0].truncated and len(r.kept[0].text) == 8
    assert [h.chunk_id for h in r.dropped] == ["small"]


def test_truncated_block_is_never_also_reported_as_dropped() -> None:
    # kept 与 dropped 必须互斥：同一块两边都出现的话，trace 的账对不上
    hits = [_hit("a", "x" * 10), _hit("b", "y" * 10)]
    r = pack(hits, limit_tokens=15, tail_min_tokens=2, counter=len)
    kept_ids = {k.hit.chunk_id for k in r.kept}
    assert kept_ids.isdisjoint({h.chunk_id for h in r.dropped})


def test_pack_with_zero_limit_drops_everything_explicitly() -> None:
    hits = [_hit("a", "xxx")]
    r = pack(hits, limit_tokens=0, tail_min_tokens=1, counter=len)
    assert r.kept == [] and r.used_tokens == 0
    assert [h.chunk_id for h in r.dropped] == ["a"]
