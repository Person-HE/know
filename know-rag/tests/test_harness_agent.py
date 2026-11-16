"""卡 21 的验收标准：agent loop 的三条护栏与消息回灌契约。

FakeToolChat 按剧本回话，同时记录每轮收到的 messages——「assistant 原样带回
tool_calls、tool 消息挂对 tool_call_id」这两条 OpenAI 契约在这里逐轮断言，
换严格端点才不会炸。
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from know_rag.domain.types import AssistantTurn, ChatMessage, TokenUsage, ToolCall
from know_rag.errors import BusinessError
from know_rag.harness.agent import run_agent
from know_rag.harness.tools import ToolRegistry, ToolSpec


class ScriptedChat:
    """按剧本回话的假模型：每轮弹一个 AssistantTurn，并记下收到的 messages。"""

    def __init__(self, script: list[AssistantTurn]) -> None:
        self._script = list(script)
        self.calls: list[list[ChatMessage]] = []

    async def complete_with_tools(
        self,
        messages: list[ChatMessage],
        *,
        tools: list[dict[str, object]],
        temperature: float = 0.0,
    ) -> AssistantTurn:
        self.calls.append(list(messages))
        if not self._script:
            raise AssertionError("剧本耗尽：agent 又调了一次模型（不该发生）")
        return self._script.pop(0)


def _turn(content: str = "", tool_calls: list[ToolCall] | None = None) -> AssistantTurn:
    return AssistantTurn(
        content=content,
        tool_calls=tool_calls or [],
        usage=TokenUsage(prompt_tokens=10, completion_tokens=5, total_tokens=15),
    )


def _mk_registry(ran: list[str]) -> ToolRegistry:
    async def kb_search(query: str) -> str:
        ran.append(query)
        return f"检索结果：{query}"

    reg = ToolRegistry()
    reg.register(
        ToolSpec(
            name="kb_search",
            description="在知识库里检索文档块",
            parameters={
                "type": "object",
                "properties": {"query": {"type": "string"}},
                "required": ["query"],
            },
            handler=kb_search,
        )
    )
    return reg


# ── 护栏零：正常链路 ────────────────────────────────────────────────


async def test_answer_without_tools_finishes_in_one_step() -> None:
    chat = ScriptedChat([_turn(content="直接回答")])
    result = await run_agent("问题", chat=chat, tools=_mk_registry([]), max_steps=3)
    assert result.text == "直接回答"
    assert result.steps == 1
    assert result.tool_trace == []
    assert result.finish == "answer"


async def test_system_prompt_comes_from_registry_and_user_is_question() -> None:
    chat = ScriptedChat([_turn(content="答")])
    await run_agent("断点续传怎么实现", chat=chat, tools=_mk_registry([]), max_steps=1)
    first = chat.calls[0]
    assert first[0].role == "system" and first[0].content  # agent_v1.md 的 system
    assert first[1] == ChatMessage(role="user", content="断点续传怎么实现")


async def test_multi_step_tool_round_trip_keeps_openai_contract() -> None:
    ran: list[str] = []
    chat = ScriptedChat(
        [
            _turn(tool_calls=[ToolCall("kb_search", '{"query": "断点续传"}', "call_1")]),
            _turn(content="答案"),
        ]
    )
    result = await run_agent("问题", chat=chat, tools=_mk_registry(ran), max_steps=4)

    assert result.steps == 2
    assert ran == ["断点续传"]  # handler 真的执行了
    # 第二轮收到的消息 = system + user + assistant(带 tool_calls) + tool(带 id)
    second = chat.calls[1]
    assert len(second) == 4
    assert second[2].role == "assistant"
    assert second[2].tool_calls is not None
    assert second[2].tool_calls[0].name == "kb_search"
    assert second[3].role == "tool"
    assert second[3].tool_call_id == "call_1"
    assert "检索结果：断点续传" in second[3].content
    # 两轮用量聚合
    assert result.usage.total_tokens == 30
    assert result.tool_trace[0].ok is True


# ── 护栏一：步数上限，显式失败不返回半成品 ──────────────────────────


async def test_max_steps_exhaustion_raises_aib004_without_half_answer() -> None:
    chat = ScriptedChat(
        [
            _turn(tool_calls=[ToolCall("kb_search", '{"query": "a"}', "call_1")]),
            _turn(tool_calls=[ToolCall("kb_search", '{"query": "b"}', "call_2")]),
        ]
    )
    with pytest.raises(BusinessError) as ei:
        await run_agent("问题", chat=chat, tools=_mk_registry([]), max_steps=2)
    assert ei.value.code == "AIB004"
    assert ei.value.detail["max_steps"] == 2
    assert len(chat.calls) == 2  # 撞线即停，不多花一轮
    trace = ei.value.detail["tool_trace"]
    assert isinstance(trace, list) and len(trace) == 2


async def test_default_max_steps_comes_from_config_not_call_site() -> None:
    # 上限是产品参数：调用点不传时走 config，这里用桩 settings 证明「没传也生效」
    import know_rag.harness.agent as am

    chat = ScriptedChat(
        [
            _turn(tool_calls=[ToolCall("kb_search", '{"query": "a"}', "c1")]),
            _turn(tool_calls=[ToolCall("kb_search", '{"query": "b"}', "c2")]),
        ]
    )
    orig = am.get_settings
    am.get_settings = lambda: SimpleNamespace(agent_max_steps=2)  # type: ignore[assignment]
    try:
        with pytest.raises(BusinessError) as ei:
            await run_agent("问题", chat=chat, tools=_mk_registry([]))  # 不传 max_steps
    finally:
        am.get_settings = orig
    assert ei.value.detail["max_steps"] == 2


# ── 护栏二：等价类循环，第二次就掐死 ────────────────────────────────


async def test_duplicate_call_short_circuits_and_handler_runs_once() -> None:
    ran: list[str] = []
    chat = ScriptedChat(
        [
            _turn(tool_calls=[ToolCall("kb_search", '{"query": "a"}', "call_1")]),
            # 键序空格不同的「同一次调用」：normalize 后必须撞重
            _turn(tool_calls=[ToolCall("kb_search", '{ "query" : "a" }', "call_2")]),
            _turn(content="基于已有结果作答"),
        ]
    )
    result = await run_agent("问题", chat=chat, tools=_mk_registry(ran), max_steps=5)

    assert ran == ["a"]  # handler 只执行了一次
    assert len(result.tool_trace) == 2
    assert result.tool_trace[1].short_circuited is True
    assert result.tool_trace[1].ok is False
    # 短路说明回灌给模型，并点名首查步号
    third = chat.calls[2]
    assert third[-1].role == "tool"
    assert third[-1].tool_call_id == "call_2"
    assert "被短路" in third[-1].content
    assert "第 1 步" in third[-1].content


# ── 护栏三：工具炸了是模型的信息，不是用户的 500 ────────────────────


async def test_tool_exception_is_fed_back_and_loop_continues() -> None:
    async def broken(query: str) -> str:
        raise RuntimeError("db down")

    reg = ToolRegistry()
    reg.register(
        ToolSpec(
            name="kb_search",
            description="检索",
            parameters={"type": "object", "properties": {"query": {"type": "string"}}},
            handler=broken,
        )
    )
    chat = ScriptedChat(
        [
            _turn(tool_calls=[ToolCall("kb_search", '{"query": "a"}', "call_1")]),
            _turn(content="工具挂了也能答"),
        ]
    )
    result = await run_agent("问题", chat=chat, tools=reg, max_steps=4)
    assert result.text == "工具挂了也能答"
    second = chat.calls[1]
    assert "工具执行失败" in second[-1].content
    assert "RuntimeError" in second[-1].content
    assert result.tool_trace[0].ok is False


async def test_bad_json_arguments_reach_model_as_failure_not_dispatch() -> None:
    # 模型吐坏参数：dispatch 拒执行，失败文本回灌，下一轮它自己改
    ran: list[str] = []
    chat = ScriptedChat(
        [
            _turn(tool_calls=[ToolCall("kb_search", '{"query": ', "call_1")]),
            _turn(tool_calls=[ToolCall("kb_search", '{"query": "改好了"}', "call_2")]),
            _turn(content="答"),
        ]
    )
    result = await run_agent("问题", chat=chat, tools=_mk_registry(ran), max_steps=5)
    assert ran == ["改好了"]  # 坏参数没执行，修正后的执行了
    second = chat.calls[1]
    assert "不是合法 JSON" in second[-1].content
    third = chat.calls[2]
    assert "检索结果：改好了" in third[-1].content
    assert result.finish == "answer"


async def test_multiple_tool_calls_in_one_turn_each_get_result_message() -> None:
    ran: list[str] = []
    chat = ScriptedChat(
        [
            _turn(
                tool_calls=[
                    ToolCall("kb_search", '{"query": "a"}', "call_1"),
                    ToolCall("kb_search", '{"query": "b"}', "call_2"),
                ]
            ),
            _turn(content="答"),
        ]
    )
    await run_agent("问题", chat=chat, tools=_mk_registry(ran), max_steps=3)
    second = chat.calls[1]
    tool_msgs = [m for m in second if m.role == "tool"]
    assert len(tool_msgs) == 2
    assert [m.tool_call_id for m in tool_msgs] == ["call_1", "call_2"]
    assert ran == ["a", "b"]
