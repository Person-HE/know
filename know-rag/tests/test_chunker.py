"""阶段 1 gate 4：分块的三条不变量。

这四条测试各自钉住 chunker 文档里写死的一条真实翻车（平移自 TS 版 ChunkService.ts）：

1. 推进单调 —— 每轮 start 严格变大。破了就是死循环，摄取进程把内存吃满。
2. 重叠不吞前进量 —— overlap 上限是 max_chars 的一半。非法配置要钳制，不许报错退出。
3. 尾部不丢 —— 末块必须覆盖到文本末尾。
4. 偏移量对得上 —— 块能按 start/end 从原文切回来，引用回跳全靠它。

刻意都构造在「边界条件」上：正常配置（1000/200）跑不出这些坑，
只有把 max/overlap 推到互相矛盾时才见血。
"""

from __future__ import annotations

import math

import pytest

from know_rag.ingest.chunker import (
    ChunkBoundary,
    _clamp_overlap,
    _find_break,
    estimate_tokens,
    sliding_window_chunk,
)

MAX = 1000
OVERLAP = 200


def _sentence_text(n_sentences: int, per: int = 37) -> str:
    """造一篇「一句一条」的中文文本：带句号边界，长度可控。"""
    unit = "系" * (per - 1) + "。"
    return unit * n_sentences


# ---------- 性质 1：推进单调 ----------


def test_starts_are_strictly_increasing() -> None:
    """任何配置下 start 都必须严格变大——这是死循环的唯一防线。"""
    text = _sentence_text(200)
    for max_chars, overlap in [(MAX, OVERLAP), (300, 299), (50, 49), (120, 60)]:
        chunks = sliding_window_chunk(text, max_chars, overlap)
        assert chunks, f"max={max_chars} overlap={overlap} 切出了空结果"
        starts = [c.start_offset for c in chunks]
        bad = [(a, b) for a, b in zip(starts, starts[1:]) if b <= a]
        assert not bad, f"max={max_chars} overlap={overlap} 出现不回进的窗口: {bad[:3]}"


def test_pathological_overlap_does_not_loop_forever() -> None:
    """overlap ≥ max_chars 是最毒的配置（重叠窗 == 前进窗）。必须靠钳制活下来。"""
    text = _sentence_text(50)
    chunks = sliding_window_chunk(text, 100, 500)  # 500 > 100，故意给非法值
    assert len(chunks) >= 2
    assert chunks[-1].end_offset == len(text)


def test_step_cap_raises_instead_of_hanging() -> None:
    """推进不变量真被破坏时要抛错，不许静默吃内存。

    这里不 mock 计数器，直接构造一个「每轮只前进 1 个字符」的极端配置：
    max=2 / overlap=1 → 钳制后 overlap=1，前进量 1，文本 20 万字符时步数越闸。
    """
    with pytest.raises(RuntimeError, match="步数超过"):
        sliding_window_chunk("a" * 200_001, 2, 1)


# ---------- 性质 2：重叠不吞前进量 ----------


def test_overlap_is_clamped_to_half_of_max() -> None:
    assert _clamp_overlap(1000, 200, 0.5) == 200  # 默认配置原样通过
    assert _clamp_overlap(1000, 900, 0.5) == 500  # 非法值钳到一半
    assert _clamp_overlap(1000, -5, 0.5) == 0  # 负数钳到 0，不报错
    assert _clamp_overlap(1000, 0, 0.5) == 0


def test_clamp_rejects_non_positive_max_chars() -> None:
    """max_chars ≤ 0 没有「钳制后能用」的解释，只能抛。"""
    with pytest.raises(ValueError, match="max_chars 必须为正"):
        _clamp_overlap(0, 10, 0.5)
    with pytest.raises(ValueError, match="max_chars 必须为正"):
        _clamp_overlap(-3, 10, 0.5)


def test_overlap_never_exceeds_half_of_advance() -> None:
    """相邻两块的重叠长度 ≤ max_chars/2：保证每轮至少前进一半，信息不重复灌满窗口。"""
    text = _sentence_text(120)
    chunks = sliding_window_chunk(text, MAX, 900)  # 非法 overlap，逼出钳制
    for a, b in zip(chunks, chunks[1:]):
        overlap_len = a.end_offset - b.start_offset
        assert overlap_len <= MAX * 0.5 + 1, f"重叠 {overlap_len} 超过一半上限"


# ---------- 性质 3：尾部不丢 ----------


def test_last_chunk_reaches_end_of_text() -> None:
    text = _sentence_text(80)
    for max_chars in (MAX, 250, 80):
        chunks = sliding_window_chunk(text, max_chars, OVERLAP)
        assert chunks[-1].end_offset == len(text), f"max={max_chars} 尾部没覆盖到"


def test_no_tail_left_behind_when_length_is_not_a_multiple() -> None:
    """长度不整除 max_chars 时，余下的零头也必须进最后一个块。"""
    text = "字" * (MAX * 3 + 7)  # 无边界字符 → 走硬切路径
    chunks = sliding_window_chunk(text, MAX, OVERLAP)
    assert chunks[-1].end_offset == len(text)
    assert chunks[-1].text, "末块不许是空串"


def test_short_text_yields_one_chunk_with_zero_offset() -> None:
    text = "很短的一段话。"
    chunks = sliding_window_chunk(text, MAX, OVERLAP)
    assert len(chunks) == 1
    assert (chunks[0].start_offset, chunks[0].end_offset) == (0, len(text))


@pytest.mark.parametrize("bad", ["", "   ", "\n\n\t "])
def test_blank_text_yields_no_chunks(bad: str) -> None:
    assert sliding_window_chunk(bad, MAX, OVERLAP) == []


# ---------- 性质 4：偏移量与原文对得上 ----------


def test_offsets_slice_back_to_the_chunk_text() -> None:
    """body 是 strip 过的，所以只要求「原文切片 strip 后 == text」，不许要求全等。"""
    text = _sentence_text(40)
    for c in sliding_window_chunk(text, 200, 60):
        assert c.text == text[c.start_offset : c.end_offset].strip()
        assert isinstance(c, ChunkBoundary)


def test_every_character_is_covered_by_some_chunk() -> None:
    """并集覆盖整篇：任何位置至少落在一个块里，否则检索召不到就是真丢了。"""
    text = _sentence_text(60)
    chunks = sliding_window_chunk(text, MAX, OVERLAP)
    covered = bytearray(len(text))
    for c in chunks:
        for i in range(c.start_offset, c.end_offset):
            covered[i] = 1
    assert sum(covered) == len(text)


# ---------- 边界回退：切点太靠前时宁可硬切 ----------


def test_find_break_prefers_late_boundary_and_falls_back_to_hard_cut() -> None:
    text = "a" * 10 + "。" + "b" * 400  # 句号在 11，远早于窗口一半
    assert _find_break(text, 0, 100, 1000) == 100  # 阈值 500，切点不够靠后 → 硬切到 end
    late = "x" * 90 + "。" + "y" * 50
    assert _find_break(late, 0, 100, 100) == 91  # 阈值 50，90 > 50 → 回退到边界后一位


def test_find_break_picks_the_last_boundary_in_window() -> None:
    text = "句子一。句子二。句子三。" + "z" * 200  # 三个 。 在 3 / 7 / 11
    cut = _find_break(text, 0, 15, 20)  # 阈值 20*0.5=10，窗口内最后一个 。 在 11
    assert cut == 12
    assert text[cut - 1] == "。"


# ---------- estimate_tokens：口径要和 TS 一致 ----------


def test_estimate_tokens_cjk_ratio() -> None:
    assert estimate_tokens("") == 0
    assert estimate_tokens("中" * 15) == 10  # 15 / 1.5
    assert estimate_tokens("a" * 20) == 5  # 20 / 4


def test_estimate_tokens_ceils_once_not_per_component() -> None:
    """中英混排：对总和取 ceil。分别取会让每块多估 0~1，累积到预算阶段就是少塞一块。"""
    mixed = "中" * 1 + "a" * 1  # 1/1.5 + 1/4 = 0.9166 → 1
    assert estimate_tokens(mixed) == 1
    assert estimate_tokens(mixed) == math.ceil(1 / 1.5 + 1 / 4)
    # 分别取 ceil 会得 1 + 1 = 2，那是错的口径
    assert estimate_tokens("中" * 2 + "a" * 2) == math.ceil(2 / 1.5 + 2 / 4)


def test_estimate_tokens_counts_extension_a_block_as_other() -> None:
    """A 区扩展（㐀-䶿）按中文算：这条锁的是码点区间，不是「看起来像中文」。"""
    assert estimate_tokens("\u3400" * 15) == 10
    assert estimate_tokens("🙂" * 8) == 2  # emoji 走 other：8/4
