# ⚠ 本文件是 AI 代写的**参考答案**：卡 21（agent loop 与三条护栏）是本人的手写目标
# （05 文档的「第 6 处手写」）。tests/test_harness_agent.py 就是重写的验收标准。
"""卡 21：agent loop——问模型、执行它要的工具、回灌，直到它给出答案或撞护栏。

不加护栏的 loop 有三个必死模式（02 卡 21 点名），对应三条护栏、三条测试：
1. **步数无上限 → 成本失控**：到 `agent_max_steps` 仍要调工具就抛 AIB004
   显式失败，**不返回半成品**——半成品答案比报错危险，因为它看起来像答案。
2. **反复用同一个查询检索（等价类循环）**：工具名+规范化参数作去重键，
   撞重不执行，直接回灌「第 N 步已经查过完全一样的」——把循环掐死在第二次，
   而不是等它烧完步数。
3. **工具异常掀桌**：dispatch 永不抛（见 tools.py），失败文本回给模型，
   它可以换查询继续——工具挂了是模型的信息，不是用户的 500。

回灌的消息形状为什么不能省：assistant 消息必须原样带回它声明的 tool_calls，
tool 结果必须带 tool_call_id——这是 OpenAI 语义的契约，宽松端点不校验，
严格端点直接 400。对着宽松端点省掉这两样，等于埋一颗「换端点就炸」的雷。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol

import structlog

from know_rag.config import get_settings
from know_rag.domain.types import AssistantTurn, ChatMessage, TokenUsage
from know_rag.errors import BusinessError, ErrorCode
from know_rag.harness.tools import ToolOutcome, ToolRegistry, dedup_key, dispatch
from know_rag.prompts import registry

log = structlog.get_logger(__name__)


class ToolCallingChat(Protocol):
    """agent 只依赖这一个口（与 domain.ports.ToolCallingChat 同形，本地重复声明
    是为了让 Protocol 检查不跨包——harness 换实现时不需要知道 ports 的存在）。"""

    async def complete_with_tools(
        self,
        messages: list[ChatMessage],
        *,
        tools: list[dict[str, object]],
        temperature: float = 0.0,
    ) -> AssistantTurn: ...


@dataclass
class AgentStep:
    """一步工具执行的留痕。args_key 是规范化后的参数——trace 里能看出
    「模型第 3 步和第 1 步查了一模一样的东西」，这是比「调了什么」更值钱的信息。"""

    step: int
    tool_name: str
    args_key: str
    ok: bool
    elapsed_ms: float = 0.0
    error: str | None = None
    result_chars: int = 0
    short_circuited: bool = False  # 护栏二触发：没执行，回灌的是短路说明


@dataclass
class AgentResult:
    text: str
    steps: int  # 消耗的模型输出轮数（含最终作答那轮）
    tool_trace: list[AgentStep] = field(default_factory=list)
    usage: TokenUsage = field(default_factory=TokenUsage)
    finish: str = "answer"  # answer | max_steps（max_steps 时不会返回，会抛）


async def run_agent(
    question: str,
    *,
    chat: ToolCallingChat,
    tools: ToolRegistry,
    prompt_name: str = "agent",
    prompt_version: int | None = None,
    max_steps: int | None = None,
) -> AgentResult:
    """一次自主多步问答。提示词从 registry 取（gate 1 同一执法面）；
    max_steps 缺省走 config——上限是产品参数不是调用点的局部决定。"""
    if max_steps is None:
        max_steps = get_settings().agent_max_steps
    prompt = registry.get(prompt_name, prompt_version)
    msgs: list[ChatMessage] = [
        ChatMessage(role="system", content=prompt.system),
        ChatMessage(role="user", content=question),
    ]
    seen: dict[str, int] = {}  # 去重键 → 首次执行的步号
    trace: list[AgentStep] = []
    usage = TokenUsage()

    for step in range(1, max_steps + 1):
        turn = await chat.complete_with_tools(
            msgs, tools=tools.openai_tools(), temperature=0.0
        )
        usage.prompt_tokens += turn.usage.prompt_tokens
        usage.completion_tokens += turn.usage.completion_tokens
        usage.total_tokens += turn.usage.total_tokens

        if not turn.tool_calls:
            return AgentResult(
                text=turn.content, steps=step, tool_trace=trace, usage=usage
            )

        # assistant 的「我要调工具」原样入栈（含 tool_calls），tool 结果挂在它后面
        msgs.append(
            ChatMessage(
                role="assistant",
                content=turn.content,
                tool_calls=tuple(turn.tool_calls),
            )
        )
        for tc in turn.tool_calls:
            key = dedup_key(tc.name, tc.arguments_json)
            if key in seen:
                # 护栏二：短路。工具消息仍要占位（契约），但内容换成短路说明，
                # 并点名是哪一步查过——模型能据此放弃这个方向。
                note = (
                    f"（被短路）这与第 {seen[key]} 步的调用完全相同，结果不会更好。"
                    "请基于已有结果作答，或更换查询关键词。"
                )
                msgs.append(ChatMessage(role="tool", content=note, tool_call_id=tc.id))
                trace.append(
                    AgentStep(step=step, tool_name=tc.name, args_key=key,
                              ok=False, short_circuited=True)
                )
                log.info("agent.short_circuit", step=step, tool=tc.name, first_seen=seen[key])
                continue
            outcome: ToolOutcome = await dispatch(tools, tc.name, tc.arguments_json)
            seen[key] = step
            msgs.append(
                ChatMessage(
                    role="tool",
                    content=outcome.content if outcome.ok else f"调用失败：{outcome.error}",
                    tool_call_id=tc.id,
                )
            )
            trace.append(
                AgentStep(
                    step=step,
                    tool_name=tc.name,
                    args_key=key,
                    ok=outcome.ok,
                    elapsed_ms=outcome.elapsed_ms,
                    error=outcome.error,
                    result_chars=len(outcome.content),
                )
            )

    # 走满 max_steps 仍在调工具：显式失败（护栏一），不带半成品文本
    raise BusinessError(
        ErrorCode.AIB004,
        f"agent 在 {max_steps} 步内未能给出回答",
        {"max_steps": max_steps, "tool_trace": [
            {"step": t.step, "tool": t.tool_name, "ok": t.ok,
             "short_circuited": t.short_circuited}
            for t in trace
        ]},
    )
