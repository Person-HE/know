"""卡 20：tool calling——把工具的 JSON schema 交给模型，执行它要的调用。

为什么 description 是本模块最重要的字段：它**不是文档是提示词**，模型靠它决定
「什么时候该用这个工具」。写成「在指定知识库中检索文档块」模型分不清它和
rerank 的边界；写成「何时该用它 + 何时不该」才能少选错——工具层提示词工程，
2026 年的新考点，就落在这行字符串上。

三条纪律：
1. 工具注册必须带 handler——只有 schema 没有实现的工具不许登记（模型真调了
   会拿到「工具没实现」，这种状态应该在建表时就爆，不是运行时才暴露）；
2. dispatch 永远返回 ToolOutcome，不抛——工具炸了是**给模型的信息**
   （「这个查询失败了，换一个」），不是掀桌子的理由（卡 21 护栏三）；
3. 坏参数不改不猜：arguments_json 解析失败就原样作为失败回灌，模型自己改——
   我们修 JSON 修出的参数，责任说不清。
"""

from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

import structlog

log = structlog.get_logger(__name__)

Handler = Callable[..., Awaitable[str]]


@dataclass(frozen=True)
class ToolSpec:
    """一个可被模型调用的工具。name 即注册键，handler 的参数名 = schema 的属性名。"""

    name: str
    description: str
    parameters: dict[str, Any]
    handler: Handler


@dataclass
class ToolOutcome:
    """dispatch 的唯一出口形态。ok=False 时 error 面向**模型**说话（它能据此换查询），
    content 里没有半成品数据——失败的结果不许被当成成功的数据喂回去。"""

    ok: bool
    content: str = ""
    error: str | None = None
    elapsed_ms: float = 0.0


class ToolRegistry:
    def __init__(self) -> None:
        self._tools: dict[str, ToolSpec] = {}

    def register(self, spec: ToolSpec) -> None:
        if spec.name in self._tools:
            raise ValueError(f"工具重复注册：{spec.name}")
        # 注册时校验 schema 三件套齐不齐：缺 description 模型就是盲选，
        # 缺 type/properties 的 schema 多数端点直接 400——建表时爆比运行时爆便宜。
        if not spec.description.strip():
            raise ValueError(f"工具 {spec.name} 的 description 不能为空")
        if spec.parameters.get("type") != "object" or "properties" not in spec.parameters:
            raise ValueError(f"工具 {spec.name} 的 parameters 必须是 object schema")
        self._tools[spec.name] = spec

    def get(self, name: str) -> ToolSpec:
        try:
            return self._tools[name]
        except KeyError:
            raise KeyError(f"未注册的工具：{name}（现有：{sorted(self._tools)}）") from None

    def __contains__(self, name: object) -> bool:
        return name in self._tools

    def __len__(self) -> int:
        return len(self._tools)

    def openai_tools(self) -> list[dict[str, object]]:
        """喂给 chat API 的 tools 字段。description 写给模型，schema 写给端点。"""
        return [
            {
                "type": "function",
                "function": {
                    "name": t.name,
                    "description": t.description,
                    "parameters": t.parameters,
                },
            }
            for t in self._tools.values()
        ]


def normalize_args(arguments_json: str) -> str:
    """去重键用的规范化：键排序 + 无空白 + 中文不转义。
    键序不同、空格不同的两次调用是**同一次**——「等价类循环」的护栏靠它识别。"""
    try:
        obj = json.loads(arguments_json)
    except json.JSONDecodeError:
        return arguments_json.strip()  # 坏 JSON 进不了 dispatch，原样作键也能撞重
    if isinstance(obj, dict):
        return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def dedup_key(name: str, arguments_json: str) -> str:
    return f"{name}:{normalize_args(arguments_json)}"


async def dispatch(
    registry: ToolRegistry, name: str, arguments_json: str
) -> ToolOutcome:
    """执行一次工具调用。**永远不抛**（护栏三的执法点）：
    未知工具、坏参数、handler 炸，全部降级成 ok=False 的文本回给模型。"""
    import time as _time

    t0 = _time.perf_counter()
    try:
        spec = registry.get(name)
    except KeyError as exc:
        return ToolOutcome(ok=False, error=str(exc))
    try:
        args = json.loads(arguments_json) if arguments_json.strip() else {}
    except json.JSONDecodeError as exc:
        return ToolOutcome(
            ok=False,
            error=f"arguments 不是合法 JSON（{exc.msg}），请修正后重试",
        )
    if not isinstance(args, dict):
        return ToolOutcome(ok=False, error="arguments 必须是 JSON 对象")
    try:
        content = await spec.handler(**args)
    except TypeError as exc:
        # 参数对不上 schema（缺参/多参）：把它当模型的可修复错误回灌
        return ToolOutcome(ok=False, error=f"参数与工具定义不符：{exc}")
    except Exception as exc:  # 工具内部的一切故障都在此降级为模型可读信息
        log.warn("tool.failed", tool=name, error=type(exc).__name__)
        return ToolOutcome(ok=False, error=f"工具执行失败：{type(exc).__name__}: {exc}")
    return ToolOutcome(
        ok=True, content=content, elapsed_ms=round((_time.perf_counter() - t0) * 1000, 1)
    )
