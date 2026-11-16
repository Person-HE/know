"""卡 20 的验收标准：注册时爆的错、dispatch 永不抛、去重键的等价类。

这些测试同时是重写 tools.py 的规格——三条测试纪律对应模块 docstring 的三条纪律。
"""

from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from typing import Any

import pytest

from know_rag.harness.tools import (
    ToolOutcome,
    ToolRegistry,
    ToolSpec,
    dedup_key,
    dispatch,
    normalize_args,
)


def _spec(
    name: str = "kb_search",
    description: str = "在知识库里检索文档块",
    parameters: dict[str, Any] | None = None,
    handler: Callable[..., Awaitable[str]] | None = None,
) -> ToolSpec:
    if parameters is None:
        parameters = {
            "type": "object",
            "properties": {"query": {"type": "string"}},
            "required": ["query"],
        }
    if handler is None:

        async def handler(query: str) -> str:
            return f"结果：{query}"

    return ToolSpec(name=name, description=description, parameters=parameters, handler=handler)


# ── 注册校验：错在建表时，不是运行时 ────────────────────────────────


def test_register_rejects_duplicate_name() -> None:
    reg = ToolRegistry()
    reg.register(_spec())
    with pytest.raises(ValueError, match="重复注册"):
        reg.register(_spec())


def test_register_rejects_empty_description() -> None:
    # description 是给模型看的提示词，空了模型就是盲选——这种工具不许登记
    with pytest.raises(ValueError, match="description"):
        ToolRegistry().register(_spec(description="   "))


def test_register_rejects_non_object_schema() -> None:
    with pytest.raises(ValueError, match="object schema"):
        ToolRegistry().register(_spec(parameters={"type": "string"}))


def test_openai_tools_shape() -> None:
    reg = ToolRegistry()
    reg.register(_spec())
    tools = reg.openai_tools()
    assert tools == [
        {
            "type": "function",
            "function": {
                "name": "kb_search",
                "description": "在知识库里检索文档块",
                "parameters": {
                    "type": "object",
                    "properties": {"query": {"type": "string"}},
                    "required": ["query"],
                },
            },
        }
    ]


# ── 去重键：键序不同、空格不同 = 同一次调用 ─────────────────────────


def test_normalize_args_is_order_and_space_insensitive() -> None:
    a = normalize_args('{"query": "断点续传", "top_k": 5}')
    b = normalize_args('{"top_k":5,"query":"断点续传"}')
    assert a == b
    # 中文不被转义成 \u——键要人能对上，trace 里才读得出「查了什么」
    assert "断点续传" in a


def test_normalize_args_bad_json_returns_stripped_raw() -> None:
    # 坏 JSON 进不了 dispatch，但原样作键仍能撞重（模型连吐两次同样的坏参数）
    assert normalize_args('  {"query": ') == '{"query":'


def test_dedup_key_includes_tool_name() -> None:
    assert dedup_key("kb_search", '{"query":"a"}') != dedup_key("kb_rerank", '{"query":"a"}')


# ── dispatch 永不抛（护栏三的执法点）────────────────────────────────


async def test_dispatch_unknown_tool_is_failure_not_exception() -> None:
    out = await dispatch(ToolRegistry(), "nope", "{}")
    assert isinstance(out, ToolOutcome)
    assert out.ok is False
    assert out.error is not None and "未注册" in out.error


async def test_dispatch_bad_json_args_fed_back_verbatim() -> None:
    # 坏参数不改不猜：原样作为失败回灌，模型自己修——我们修 JSON 修出的参数责任说不清
    ran: list[str] = []

    async def handler(query: str) -> str:
        ran.append(query)
        return "ok"

    reg = ToolRegistry()
    reg.register(_spec(handler=handler))
    out = await dispatch(reg, "kb_search", '{"query": ')
    assert out.ok is False
    assert out.error is not None and "不是合法 JSON" in out.error
    assert ran == []  # handler 一次都不该执行


async def test_dispatch_non_object_args_rejected() -> None:
    reg = ToolRegistry()
    reg.register(_spec())
    out = await dispatch(reg, "kb_search", '"just a string"')
    assert out.ok is False
    assert out.error is not None and "JSON 对象" in out.error


async def test_dispatch_param_mismatch_is_model_fixable_error() -> None:
    reg = ToolRegistry()
    reg.register(_spec())
    out = await dispatch(reg, "kb_search", '{"q": "x"}')  # 键名对不上 schema
    assert out.ok is False
    assert out.error is not None and "参数与工具定义不符" in out.error


async def test_dispatch_handler_exception_is_contained() -> None:
    async def broken(query: str) -> str:
        raise RuntimeError("db down")

    reg = ToolRegistry()
    reg.register(_spec(handler=broken))
    out = await dispatch(reg, "kb_search", '{"query": "x"}')
    assert out.ok is False
    assert out.error is not None
    assert "RuntimeError" in out.error
    assert out.content == ""  # 失败的结果不许带半成品数据


async def test_dispatch_success_returns_content_and_elapsed() -> None:
    reg = ToolRegistry()
    reg.register(_spec())
    out = await dispatch(reg, "kb_search", '{"query": "断点续传"}')
    assert out.ok is True
    assert out.content == "结果：断点续传"
    assert out.elapsed_ms >= 0.0


def test_outcome_ok_defaults_carry_no_error() -> None:
    out = ToolOutcome(ok=True, content="x")
    assert out.error is None
    bad = ToolOutcome(ok=False, error="e")
    assert bad.content == ""


def test_json_roundtrip_of_normalized_args_is_stable() -> None:
    # 规范化输出必须自身稳定：normalize(normalize(x)) == normalize(x)，
    # 否则两次同样的调用会生成两个键，护栏二漏放循环
    raw = json.dumps({"query": "断点续传", "top_k": 5}, ensure_ascii=False)
    once = normalize_args(raw)
    assert normalize_args(once) == once
