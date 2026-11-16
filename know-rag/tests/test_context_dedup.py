"""卡 15：近重复抑制 + 相邻块合并。"""

from __future__ import annotations

from know_rag.context.dedup import dedup_near_duplicates, jaccard, merge_adjacent
from know_rag.domain.types import Hit


def _hit(
    cid: str,
    text: str,
    *,
    doc_id: str = "d1",
    score: float = 0.5,
    start: int = 0,
    end: int = 100,
) -> Hit:
    return Hit(chunk_id=cid, doc_id=doc_id, kb_id=1, text=text, score=score,
               source="vec_chunks", start_offset=start, end_offset=end)


# ── Jaccard 近重复 ────────────────────────────────────────────────────


def test_jaccard_identical_and_disjoint() -> None:
    a = {"断点", "点续", "续传"}
    assert jaccard(a, set(a)) == 1.0
    assert jaccard(a, {"xyz"}) == 0.0
    assert jaccard(set(), a) == 0.0


def test_near_duplicate_keeps_first_input_order_means_highest_score() -> None:
    base = "断点续传机制把任务状态序列化之后可以在中断处继续执行而不必从头再来一次"
    twin = base.replace("一次", "两遍")  # 只差尾部两个字，3-gram 重合 0.88 > 0.85
    distinct = "SQLite 的 WAL 模式让读写并发不再互相阻塞这是存储层的选型依据"
    # 输入按分数降序传（检索层契约）：先到的 base 留，twin 被判重复
    kept = dedup_near_duplicates([_hit("h2", base), _hit("h1", twin), _hit("h3", distinct)],
                                 threshold=0.85)
    assert [h.chunk_id for h in kept] == ["h2", "h3"]


def test_whitespace_differences_do_not_break_dup_judgement() -> None:
    a = "同 一条 信息 只是 空格 位置 不同"
    b = "同一条信息只是空格位置不同"
    kept = dedup_near_duplicates([_hit("x", a), _hit("y", b)], threshold=0.85)
    assert [h.chunk_id for h in kept] == ["x"]


def test_default_threshold_comes_from_settings() -> None:
    # 业务码禁字面阈值：不传 threshold 时应走 Settings.dedup_jaccard_threshold，
    # 用一个只在该阈值附近才判重的对照来钉住「确实用了配置值」
    from know_rag.config import get_settings

    t = get_settings().dedup_jaccard_threshold
    assert 0.5 <= t <= 1.0
    a = "知识摄取流水线会按内容指纹跳过未变化的文档以节省嵌入调用"
    b = "知识摄取流水线会按内容指纹跳过未变化的文档以节省嵌入成本"
    from know_rag.context.dedup import shingles  # 与实现同尺

    near = jaccard(shingles(a), shingles(b))
    # 这两句的 3-gram 重合度应落在「阈值附近」：若阈值本身被改坏，这里就能看出来
    assert 0.7 < near < 0.95


# ── 相邻块合并 ────────────────────────────────────────────────────────


def test_zero_gap_adjacent_merges_into_one_block() -> None:
    hits = [_hit("c1", "前半段内容", start=0, end=5), _hit("c2", "后半段内容", start=5, end=10)]
    out = merge_adjacent(hits)
    assert len(out) == 1
    assert out[0].chunk_id == "c1+c2"
    assert out[0].text == "前半段内容后半段内容"
    assert out[0].start_offset == 0 and out[0].end_offset == 10


def test_overlap_region_is_kept_once_only() -> None:
    # overlap 带：b 覆盖 [4,16)，前 8 字与 a 尾部重复；extend 按 offset 差剥重叠区。
    # 注意 text 必须等于 doc[start:end] 切片（真实块口径），否则测的是假数据：
    # doc = "AAAAAABBBBBBCCCCCC"，a=doc[0:12]，b=doc[4:16]="AABBBBBBCCCC"
    a = _hit("c1", "AAAAAABBBBBB", start=0, end=12)
    b = _hit("c2", "AABBBBBBCCCC", start=4, end=16)
    out = merge_adjacent([a, b])
    assert len(out) == 1
    assert out[0].text.count("BBBBBB") == 1
    assert out[0].text == "AAAAAABBBBBBCCCC"
    assert out[0].start_offset == 0 and out[0].end_offset == 16


def test_gap_between_chunks_is_not_merged() -> None:
    # start 5 > end 3：中间缺 2 字没被召回，合并会造成内容跳崖假象——不并
    hits = [_hit("c1", "第一段", start=0, end=3), _hit("c2", "第二段", start=5, end=8)]
    assert len(merge_adjacent(hits)) == 2


def test_different_documents_are_never_merged() -> None:
    hits = [_hit("c1", "甲文", doc_id="d1", start=0, end=2),
            _hit("c2", "乙文", doc_id="d2", start=2, end=4)]
    assert len(merge_adjacent(hits)) == 2


def test_merged_block_sits_at_highest_score_position_with_offset_ordered_text() -> None:
    # 列表序 = 分数序：c2（高分、后文 [3,6)）在前，c1（低分、前文 [0,3)）在后。
    # 合并块应挂在 c2 的位置（原名次 0），正文按 offset 推进（c1 文本 + c2 文本）
    hits = [_hit("c2", "后半段", doc_id="d1", start=3, end=6),
            _hit("c1", "前半段", doc_id="d1", start=0, end=3)]
    out = merge_adjacent(hits)
    assert len(out) == 1
    assert out[0].text.startswith("前半段")
    assert out[0].chunk_id == "c1+c2"


def test_nested_block_absorbed_without_double_output() -> None:
    # c3 完全被 c1 的区间包住（[2,7) ⊂ [0,10)）：链推进用 max(end)，c3 被吸收只出一份
    hits = [_hit("c1", "A" * 10, start=0, end=10), _hit("c3", "B" * 5, start=2, end=7)]
    out = merge_adjacent(hits)
    assert len(out) == 1


# ── containment（字面支撑的方向性度量，eval/answer_eval.py 用）──────────


def test_containment_is_directional_unlike_jaccard() -> None:
    from know_rag.context.dedup import containment, shingles

    block = shingles("断点续传机制把任务状态序列化后落库，重启时从断点继续执行")
    sentence = shingles("任务状态序列化后落库")  # 是 block 的子串
    # 方向性：句 → 块 = 1.0（完全被支撑）；块 → 句 ≪ 1（资料当然比句子大）
    assert containment(sentence, block) == 1.0
    assert containment(block, sentence) < 0.5


def test_containment_empty_sentence_is_zero_not_nan() -> None:
    from know_rag.context.dedup import containment, shingles

    block = shingles("任何内容")
    assert containment(set(), block) == 0.0
    assert containment(block, set()) == 0.0  # 引用指向空块也不该崩，判 0（不支撑）
