"""分块：句子边界滑窗。实现口径平移自 TS 版 `ChunkService.ts:104-161`。

为什么值得平移而不是「重写一个更聪明的」：那段实现里每一条防御都对应一次真实翻车，
注释里写死了不变量。Python 版要保住的是这些不变量，不是我的想象力。

三条必须恒成立的性质（阶段 1 的四条测试就是钉它们的，测试文件由你手写）：

1. **推进单调**：每轮 `start` 严格递增。不成立 → 死循环 → 摄取进程把内存吃满。
2. **重叠不吞前进量**：`overlap <= max_chars/2`。非法配置（overlap ≥ max_chars）时
   「重叠窗」退化成「无前进窗」，必须钳制而不是报错退出——默认配置 1000/200 不受影响。
3. **尾部不丢**：末块覆盖到文本末尾就终止；块长小于重叠量时再切只会产出重复块，直接终止。

注意与 TS 版的一处刻意差异：TS 里 `text.slice()` 按 UTF-16 码元算长度，中文 BMP 内是 1 字=1，
Python 的 `str` 按码点算，遇到 emoji/代理对时两者偏移量会差 1。`start_offset/end_offset`
在 Python 版一律按 **码点** 计，写进 DB 时列名保持 `start_offset`，语义在文档里说明，
别让「偏移量」被误当成字节数——引用回跳全靠它对得上。
"""

from __future__ import annotations

import math

from know_rag.config import get_settings
from know_rag.context.tokens import estimate_tokens  # noqa: F401  再导出：pipeline 与 gate4 测试从这里取唯一的 token 尺子

__all__ = ["ChunkBoundary", "estimate_tokens", "sliding_window_chunk", "MAX_CHUNK_STEPS"]

# 分块步数的硬上限：正常文档远达不到，只是死循环的最后一道闸（对齐 TS 的 MAX_CHUNK_STEPS）。
MAX_CHUNK_STEPS = 100_000

# 句子边界候选：中英句号 + 换行 + 分号 + 问号感叹号。
# TS 版只看 。. 和 \n 三种；这里把 ！？; 也认上，因为他语料里「一句一条」的账本很多
# （最长的产品语料单篇 17.6 万字、507 个标题，见本机 eval_data/results/corpus_inventory.md
# 的「达门槛里最大的 20 篇」；篇名与路径不进仓库，理由见 05 文档与 .gitignore）。
_BOUNDARY_CHARS = ("。", ".", "！", "？", "\n", ";", "；")


class ChunkBoundary:
    """一个块在原文中的位置与文本。"""

    __slots__ = ("text", "start_offset", "end_offset")

    def __init__(self, text: str, start_offset: int, end_offset: int) -> None:
        self.text = text
        self.start_offset = start_offset
        self.end_offset = end_offset

    def __repr__(self) -> str:
        return f"ChunkBoundary({self.start_offset}:{self.end_offset}, len={len(self.text)})"


def _clamp_overlap(max_chars: int, overlap_chars: int, ratio: float) -> int:
    """把重叠量钳到 [0, max_chars*ratio]（ratio 默认 0.5，业界常规上限）。

    这是性质 2 的唯一防线。TS 版同款钳制（`Math.min(overlapChars, maxChars/2)`），
    理由不是「好看」，是不钳制就会死循环或静默丢尾部文本。
    """
    if max_chars <= 0:
        raise ValueError(f"max_chars 必须为正，收到 {max_chars}")
    return max(0, min(overlap_chars, int(max_chars * ratio)))


def _find_break(text: str, start: int, end: int, max_chars: int) -> int:
    """在 [start, end) 里找最后一个句子边界，返回建议的切点（含边界字符）。

    找不到「足够靠后」的边界就退回硬切：切点太靠前会让块长度失控，
    阈值沿用 TS 的 `> max_chars * 0.5`，即至少在窗口一半之后才允许回退到边界。
    """
    slice_ = text[start:end]
    last = -1
    for ch in _BOUNDARY_CHARS:
        last = max(last, slice_.rfind(ch))
    if last > max_chars * 0.5:
        return start + last + 1
    return end


def sliding_window_chunk(
    text: str,
    max_chars: int | None = None,
    overlap_chars: int | None = None,
) -> list[ChunkBoundary]:
    """滑窗切块。返回的每个块都带原文偏移，供阶段 6 的「相邻块合并」和引用回跳用。"""
    s = get_settings()
    max_chars = s.chunk_max_chars if max_chars is None else max_chars
    overlap_chars = s.chunk_overlap_chars if overlap_chars is None else overlap_chars

    if not text or not text.strip():
        return []

    if len(text) <= max_chars:
        return [ChunkBoundary(text.strip(), 0, len(text))]

    overlap = _clamp_overlap(max_chars, overlap_chars, s.chunk_overlap_max_ratio)
    chunks: list[ChunkBoundary] = []
    start = 0
    steps = 0

    while start < len(text):
        steps += 1
        if steps > MAX_CHUNK_STEPS:
            # 走到这里说明推进不变量已经破了；宁可抛错也不要静默死循环（性质 1 的兜底）。
            raise RuntimeError(
                f"sliding_window_chunk 步数超过 {MAX_CHUNK_STEPS}"
                f"（text={len(text)}, max_chars={max_chars}, "
                f"overlap={overlap_chars}, start={start}）"
            )

        end = min(start + max_chars, len(text))
        if end < len(text):
            end = _find_break(text, start, end, max_chars)

        body = text[start:end].strip()
        if body:
            chunks.append(ChunkBoundary(body, start, end))

        if end >= len(text):
            # 末块已覆盖到文本末尾（性质 3）。不终止的话，当
            # len(text) - start == overlap 时 start 原地不动 → 死循环。
            break

        nxt = end - overlap
        if nxt <= start:
            # 块长已经小于重叠量，再切只会产出重复块（性质 1 + 3 的交叉防线）。
            break

        start = nxt

    return chunks
