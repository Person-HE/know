"""卡 14 验收铁律 + 装配段的裁剪规则与 trace 账目。

counter 同样注入 len-based 假尺子：装配层要验的是**谁被裁、裁到哪、账对不对**，
token 语义归卡 13 自己的测试。
"""

from __future__ import annotations

from know_rag.context.assemble import assemble_context
from know_rag.context.budget import Budget
from know_rag.domain.types import ChatMessage, Hit


def _hit(cid: str, text: str, *, doc_id: str | None = None, start: int = 0, end: int = 100) -> Hit:
    # doc_id 默认按 cid 隔开：装配测试的对照组必须是「不同文档的独立块」，
    # 否则同 doc 同区间会被 merge_adjacent 全并成一块，测不到装箱段。
    return Hit(chunk_id=cid, doc_id=doc_id or f"doc_{cid}", kb_id=1, text=text, score=0.5,
               source="rrf_fused", start_offset=start, end_offset=end)


_B4000 = Budget(window_tokens=4000, output_reserve=800, tool_schema=200,
                system=600, memory=400, history=600)  # for_chunks = 1400


def test_iron_rule_question_never_truncated_at_window_4000() -> None:
    """卡 14 的点名测试：窗口 4000、资料堆爆，用户原始问题必须一字不差在末尾。"""
    huge = [_hit(f"c{i}", "信" * 3000) for i in range(6)]
    question = "断点续传失败时任务状态到底存不存在数据库里？"
    a = assemble_context(
        question=question,
        hits=huge,
        system_prompt="你是知识库助手。",
        budget=_B4000,
        counter=len,
    )
    last = a.messages[-1]
    assert last.role == "user"
    assert last.content.endswith(question)  # 原样、在末尾、没被截
    assert a.trace["question_tokens"] == len(question)


def test_question_tokens_are_deducted_before_chunks() -> None:
    # 问题先记账：chunk_limit = for_chunks − question_tokens，不是事后挤
    q = "问" * 100
    a = assemble_context(question=q, hits=[], system_prompt="s", budget=_B4000, counter=len)
    assert a.trace["chunk_limit"] == _B4000.for_chunks - 100


def test_dedup_and_merge_happen_before_packing() -> None:
    base = "断点续传机制把任务状态序列化之后可以在中断处继续执行而不必从头再来一次"
    twin = base.replace("一次", "两遍")
    a = assemble_context(
        question="q", hits=[_hit("h1", base), _hit("h2", twin)],
        system_prompt="s", budget=_B4000, dedup_threshold=0.85, counter=len,
    )
    assert a.trace["dedup_removed"] == 1
    assert a.trace["input_chunks"] == 2


def test_kept_and_dropped_are_recorded_in_trace() -> None:
    hits = [_hit("a", "x" * 500), _hit("b", "y" * 500), _hit("c", "z" * 5000)]
    # for_chunks 1400 − 问题 1 = 1399：a b 整块进，c 吃剩 399 ≥ 尾块下限 → 半块，之后无
    a = assemble_context(question="Q", hits=hits, system_prompt="s", budget=_B4000, counter=len)
    kept_ids = [k["chunk_id"] for k in a.trace["kept"]]
    assert kept_ids == ["a", "b", "c"]
    assert a.trace["kept"][2]["truncated"] is True
    assert a.trace["budget_dropped"] == []
    assert not {k["chunk_id"] for k in a.trace["kept"]} & set(a.trace["budget_dropped"])


def test_no_materials_says_so_instead_of_leaving_a_void() -> None:
    a = assemble_context(question="为什么", hits=[], system_prompt="s", budget=_B4000, counter=len)
    assert "没有可用资料" in a.messages[-1].content
    assert a.messages[-1].content.endswith("为什么")


def test_history_keeps_most_recent_within_its_own_allowance() -> None:
    hist = [ChatMessage(role="user", content="h" * 100) for _ in range(10)]
    a = assemble_context(question="Q", hits=[], system_prompt="s",
                         history=hist, budget=_B4000, counter=len)
    # history 额度 600 → 最新 6 条
    assert a.trace["history_kept"] == 6
    assert a.trace["history_dropped"] == 4
    # 中间消息按时间正序排在 system 与最终 user 之间
    roles = [m.role for m in a.messages][:-1]
    assert roles == ["system"] + ["user"] * 6


def test_memory_over_budget_is_tail_cut_not_dropped() -> None:
    mem = "M" * 1000
    a = assemble_context(question="Q", hits=[], system_prompt="s",
                         memory_block=mem, budget=_B4000, counter=len)
    assert a.trace["memory_truncated"] is True
    sys_msg = a.messages[0].content
    assert "（超额截断）" in sys_msg
    assert "M" * 400 in sys_msg and "M" * 401 not in sys_msg


def test_system_prompt_is_never_silently_cut_only_flagged() -> None:
    sysp = "S" * 900  # 超出 system 额度 600
    a = assemble_context(question="Q", hits=[], system_prompt=sysp, budget=_B4000, counter=len)
    assert a.trace["system_over_allocation"] is True
    assert "S" * 900 in a.messages[0].content  # 原样保留，超额是提示词层的 bug 要报给它


def test_trace_budget_row_and_est_total_present() -> None:
    a = assemble_context(question="Q", hits=[_hit("a", "x" * 10)],
                         system_prompt="s", budget=_B4000, counter=len)
    assert a.trace["budget"]["for_chunks"] == 1400
    assert a.trace["est_prompt_tokens"] == sum(len(m.content) for m in a.messages)
    assert a.est_prompt_tokens > 0  # 这条走真尺子，只要求可算


def test_trace_records_concrete_prompt_version_not_latest() -> None:
    """阶段 7 gate 的「trace 落版本号」落在装配层：版本号和 chunk 数、
    question_tokens 同表，「召回没变但答案变差」才可能被判给提示词而不是检索。
    这里显式传 v1——传了 v1 却落 v2 就是那次 registry.get bug 的下游表现。"""
    from know_rag.prompts import registry

    p = registry.get("rag", 1)
    a = assemble_context(question="Q", hits=[_hit("a", "x" * 10)],
                         system_prompt=p.system, budget=_B4000, counter=len, prompt=p)
    assert a.trace["prompt"] == {"name": "rag", "version": 1}


def test_prompt_row_absent_when_caller_passes_none() -> None:
    """不传就不写，而不是写个「unknown」：缺字段说明这条链路还没接版本化，
    统计里能一眼看出哪些链路没接上；假填 unknown 会把「没接」洗成「接了但没版本」。"""
    a = assemble_context(question="Q", hits=[], system_prompt="s", budget=_B4000, counter=len)
    assert "prompt" not in a.trace
