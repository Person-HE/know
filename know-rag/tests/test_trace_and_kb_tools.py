"""trace 聚合接口（gate 4）与 kb_search 工具接线的验收。

聚合的纪律是「没有自己的口径」：每条测试都是先手写出该有的数，再断言
聚合器算出同一个数——对不上就是聚合器错了，不是测试迁就实现。
"""

from __future__ import annotations

from pathlib import Path

import pytest

from know_rag.harness.kb_tools import format_hits_for_agent, make_kb_search_tool
from know_rag.harness.tools import ToolRegistry, dispatch
from know_rag.harness.trace import PromptAgg, TraceRecord, TraceStore, aggregate, render
from know_rag.domain.types import Hit


def _rec(**kw: object) -> TraceRecord:
    base: dict[str, object] = {
        "trace_id": "t1",
        "ts": "2026-10-17T00:00:00+00:00",
        "kb_id": 1,
        "question": "q",
        "route": "bm25",
        "prompt_name": "rag",
        "prompt_version": 1,
    }
    base.update(kw)
    return TraceRecord(**base)  # type: ignore[arg-type]


# ── TraceStore：JSONL 落盘与坏行计数 ─────────────────────────────────


def test_store_roundtrip_and_bad_line_counting(tmp_path: Path) -> None:
    store = TraceStore(tmp_path / "traces")
    store.append(_rec(trace_id="a"))
    store.append(_rec(trace_id="b", prompt_version=2))
    with store.path.open("a", encoding="utf-8") as f:
        f.write("{broken\n")  # 半截写入（崩溃/断电的形态）
    records, bad = store.load_all()
    assert [r.trace_id for r in records] == ["a", "b"]
    assert bad == 1  # 坏行计数报出来，不许静默丢


def test_store_extra_keys_are_forward_compatible(tmp_path: Path) -> None:
    # 8.5 往 record 加字段后，旧读法不该炸；缺必填字段才算坏行
    store = TraceStore(tmp_path / "traces")
    store.append(_rec(trace_id="a"))
    with store.path.open("a", encoding="utf-8") as f:
        f.write('{"future_field": 1}\n')  # 缺必填 → 坏行
    records, bad = store.load_all()
    assert len(records) == 1 and bad == 1


# ── aggregate：每列先手写答案再断言 ──────────────────────────────────


def test_aggregate_groups_by_prompt_version_with_hand_computed_numbers() -> None:
    records = [
        # rag_v1：3 条，1 拒答 → 1/3；1 条非法引用（citations_post 越界）→ 1/3；
        # 召回块数 (2+4+6)/3 = 4；p95 = 最大值 300（最近邻秩，n=3 时 ceil(2.85)-1=2）
        _rec(trace_id="a", refused=True, citations_post=[], n_materials=2, elapsed_ms=100),
        _rec(trace_id="b", refused=False, citations_post=[9], n_materials=4, elapsed_ms=200),
        _rec(trace_id="c", refused=False, citations_post=[1], n_materials=6, elapsed_ms=300),
        # rag_v2：1 条错误行——不计入率值分母（链路故障不是模型行为）
        _rec(trace_id="d", prompt_version=2, error="AIF002: 模型调用失败"),
    ]
    aggs = aggregate(records)
    v1 = next(a for a in aggs if a.prompt_version == 1)
    v2 = next(a for a in aggs if a.prompt_version == 2)
    assert v1.n == 3 and v1.errors == 0
    assert v1.refused_rate == pytest.approx(1 / 3)
    assert v1.illegal_rate == pytest.approx(1 / 3)
    assert v1.avg_n_materials == pytest.approx(4.0)
    assert v1.p95_elapsed_ms == pytest.approx(300.0)
    assert v2.n == 1 and v2.errors == 1
    assert v2.refused_rate != v2.refused_rate  # nan：没有可用行就不出数，不装 0


def test_p95_nearest_rank_not_interpolated() -> None:
    # n=4：ceil(0.95*4)-1 = 3 → 最大值。插值分位数会编出 250 这种没发生过的数
    from know_rag.harness.trace import _p95

    assert _p95([100, 200, 300, 400]) == 400.0
    assert _p95([]) != _p95([])  # 空样本 nan


def test_render_includes_calibration_notes() -> None:
    text = render([PromptAgg(prompt_name="rag", prompt_version=1, n=3, errors=0,
                             refused_rate=1 / 3, illegal_rate=0.0,
                             avg_n_materials=4.0, p95_elapsed_ms=300.0)], bad_lines=2)
    assert "坏行 2 条" in text
    assert "手算复核" in text  # 口径提示必须在报表里，不只在 docstring 里


# ── kb_search 工具接线 ───────────────────────────────────────────────


def _hit(cid: str, text: str) -> Hit:
    return Hit(chunk_id=cid, doc_id="d-1", kb_id=1, text=text, score=1.0, source="bm25")


class FakeRetriever:
    def __init__(self, hits: list[Hit]) -> None:
        self.hits = hits
        self.calls: list[tuple[str, int, int]] = []

    async def search(self, query: str, kb_id: int, k: int) -> list[Hit]:
        self.calls.append((query, kb_id, k))
        return self.hits


async def test_kb_search_tool_formats_numbered_blocks() -> None:
    retriever = FakeRetriever(
        [_hit("c-1", "断点续传把状态落库。"), _hit("c-2", "记忆存 memories 表。")]
    )
    spec = make_kb_search_tool(retriever, kb_id=1, top_k=8)
    reg = ToolRegistry()
    reg.register(spec)
    out = await dispatch(reg, "kb_search", '{"query": "断点续传"}')
    assert out.ok is True
    assert "【1】(d-1/c-1)" in out.content
    assert "【2】(d-1/c-2)" in out.content
    assert retriever.calls == [("断点续传", 1, 8)]


async def test_kb_search_empty_result_says_so_explicitly() -> None:
    # 空串回灌后模型会自己编「检索到了」的语境——必须显式说没有找到
    spec = make_kb_search_tool(FakeRetriever([]), kb_id=1)
    reg = ToolRegistry()
    reg.register(spec)
    out = await dispatch(reg, "kb_search", '{"query": "x"}')
    assert out.ok is True
    assert "无检索结果" in out.content


def test_kb_search_description_tells_model_when_to_use() -> None:
    # description 是给模型的提示词（卡 20）：「何时该用」必须写进注册信息
    spec = make_kb_search_tool(FakeRetriever([]), kb_id=1)
    assert "何时" in spec.description and "不该用" in spec.description


def test_format_hits_empty_is_not_empty_string() -> None:
    assert format_hits_for_agent([]) != ""
