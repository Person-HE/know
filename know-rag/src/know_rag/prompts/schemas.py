# ⚠ 本文件是 AI 代写的**参考答案**：卡 18（结构化输出与失败修复回路）是本人的手写目标
# （05 文档的「第 7 处手写」）。tests/test_prompts_schemas.py 就是重写的验收标准。
"""卡 18：结构化输出与失败修复回路。

TS 版输出侧的三种静默兜底都在这里被禁止（02 卡 18 点名的病）：
`JSON.parse` 失败→整段原文当摘要；正则捞 JSON→失败返回 None→上层当「无关系」。
**「无关系」和「模型输出坏了」是两个完全不同的事实，被同一个 None 合并了。**
Python 版的对应物：校验失败绝不返回 None、绝不原样兜底——
①把 pydantic 的**逐字段结构化错误**回喂给模型重出（这就是为什么 schema 用 pydantic：
`e.errors()` 能说清「哪个字段、错成什么样」，模糊的「格式不对」模型改不动）；
②耗尽修复次数后抛 AIB005 显式失败，**带原始输出**，好排查。

成本口径（卡的最后一句，也是最容易被忘掉的一句）：一次修复≈输出 token 翻倍。
所以 `StructuredResult` 把 attempts / repair_triggered / 累计 usage 一起带回来——
「修复率」和「修复带来的收益」要同表进评测，只看成功率涨是半个谎言。
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import TypeVar

from pydantic import BaseModel, Field, ValidationError

from know_rag.config import get_settings
from know_rag.domain.ports import ChatModel
from know_rag.domain.types import ChatMessage, TokenUsage
from know_rag.errors import AIB005_HINT, ErrorCode, BusinessError
from know_rag.prompts import registry

# ── schema 定义 ───────────────────────────────────────────────────────


class RagAnswer(BaseModel):
    """RAG 一次回答的结构。

    citations 是**资料编号**（assemble 渲染的 [n]），不是 chunk_id：
    让模型抄 16 位哈希是徒增出错面，编号→chunk_id 的映射在调用方手里，
    校验（卡 19 第四步）也在调用方做。
    extra 字段：pydantic 默认 ignore——模型多吐的字段不该触发整轮修复重烧 token；
    但 required 字段缺一个就修，因为缺字段=缺信息，不可默认。
    """

    answerable: bool
    answer: str
    citations: list[int] = Field(default_factory=list)


T = TypeVar("T", bound=BaseModel)

_FENCE = re.compile(r"```(?:json)?\s*(.*?)```", re.DOTALL)


def _scan_object(text: str) -> str:
    """从首个 `{` 起做**带字符串感知**的配对扫描，返回完整对象子串。

    为什么不是朴素的 `\\{.*?\\}`：answer 字段里合法地可能出现 `{`（引用代码块），
    非感知扫描会在错误的位置收口，把一个能救的 JSON 判死、白烧一轮修复。
    找不到配对就原样返回——判死权交给 pydantic，不在这里美化。
    """
    start = text.find("{")
    if start == -1:
        return text
    depth = 0
    in_str = False
    esc = False
    for i in range(start, len(text)):
        c = text[i]
        if in_str:
            if esc:
                esc = False
            elif c == "\\":
                esc = True
            elif c == '"':
                in_str = False
            continue
        if c == '"':
            in_str = True
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return text[start : i + 1]
    return text


def extract_json_block(text: str) -> str:
    """从模型输出里取 JSON 对象：裸 JSON → 围栏 → 配对扫描。

    只做「取候选」不做「修语法」——尾逗号、单引号这类"帮它改错"的行为会把
    侥幸解析出的残次品当成功输出。取不到就把原文交给 pydantic 判死，
    失败信息（原样进 detail）比一个被我们美化过的成功诚实。
    """
    text = text.strip()
    if not text.startswith("{"):
        m = _FENCE.search(text)
        if m:
            text = m[1].strip()
    return _scan_object(text)


class OutputMalformedError(BusinessError):
    """修复耗尽后的显式失败（AIB005）。detail 必带 raw：没有原始输出无法排查。"""

    def __init__(self, *, errors: list[dict[str, object]], raw: str, attempts: int) -> None:
        super().__init__(
            ErrorCode.AIB005,
            AIB005_HINT,
            {"errors": errors, "raw": raw[:2000], "attempts": attempts},
        )
        self.errors = errors
        self.raw = raw


@dataclass
class StructuredResult:
    """成功也要把账带回来：attempts/repair_triggered/累计 usage/逐轮 usage。

    卡 18 的成本口径条款：修复触发率与平均额外输出 token 从这里的字段聚合，
    阶段 8.5 的 `cli stats` 直接消费，不再二次埋点。
    `attempt_usages` 为什么要有：gate 4 要的是「修复额外烧了多少输出 token」，
    只有累计数算不出它（你得拿第二轮减第一轮）；逐轮记账让这笔账可精确回收，
    不靠「修复≈翻倍」这种拿不准的倍数估计。
    """

    value: BaseModel
    attempts: int  # 1 = 一次过
    repair_triggered: bool
    usage: TokenUsage
    raw: str
    attempt_usages: list[TokenUsage] = field(default_factory=list)

    @property
    def extra_output_tokens(self) -> int:
        """修复轮次的输出 token 之和。一次过时恒为 0——这个 0 是算出来的，不是默认值。"""
        return sum(u.completion_tokens for u in self.attempt_usages[1:])


async def complete_structured(
    *,
    chat: ChatModel,
    messages: list[ChatMessage],
    schema: type[T],
    max_repairs: int | None = None,
    temperature: float = 0.0,
) -> StructuredResult:
    """带修复回路的结构化生成。

    与卡 18 伪码的两处刻意不同，各有各的为什么：
    1. 回喂错误用**登记过的模板**（schema_repair_v1）而不是 f-string——
       gate 1 要求业务码零内嵌提示词；且修复话术本身将来也要 A/B，得能编版本。
    2. usage 逐次累计返回——不记这笔账，「修复≈输出翻倍」就只是一句口号。
    """
    if max_repairs is None:
        max_repairs = get_settings().schema_max_repairs
    msgs = list(messages)
    usage = TokenUsage()
    attempt_usages: list[TokenUsage] = []
    repair_tpl = registry.get("schema_repair")
    last_errors: list[dict[str, object]] = []
    last_raw = ""
    for attempt in range(max_repairs + 1):
        result = await chat.complete(msgs, temperature=temperature)
        usage.prompt_tokens += result.usage.prompt_tokens
        usage.completion_tokens += result.usage.completion_tokens
        usage.total_tokens += result.usage.total_tokens
        attempt_usages.append(result.usage)
        last_raw = result.content
        try:
            value = schema.model_validate_json(extract_json_block(last_raw))
        except ValidationError as exc:
            last_errors = _safe_errors(exc)
            if attempt == max_repairs:
                raise OutputMalformedError(
                    errors=last_errors, raw=last_raw, attempts=attempt + 1
                ) from exc
            # 回灌顺序：先它上一轮说了什么，再说哪里错——只给错误不给原文，
            # 模型会把它以为"已经交卷"的内容当没发生过，复述同一份坏 JSON
            msgs.append(ChatMessage(role="assistant", content=last_raw))
            msgs.append(
                ChatMessage(
                    role="user",
                    content=repair_tpl.render_user(
                        errors=json.dumps(last_errors, ensure_ascii=False, default=str)[:800]
                    ),
                )
            )
            continue
        return StructuredResult(
            value=value,
            attempts=attempt + 1,
            repair_triggered=attempt > 0,
            usage=usage,
            raw=last_raw,
            attempt_usages=attempt_usages,
        )
    raise AssertionError("for 循环出口不可达：耗尽路径已在循环内 raise")


def _safe_errors(exc: ValidationError) -> list[dict[str, object]]:
    """pydantic errors() 里可能混有不可 JSON 序列化的 ctx——降级为字符串视图。"""
    out: list[dict[str, object]] = []
    for e in exc.errors():
        item: dict[str, object] = {}
        for k, v in e.items():
            try:
                json.dumps(v, ensure_ascii=False, default=str)
                item[k] = v
            except (TypeError, ValueError):
                item[k] = str(v)
        out.append(item)
    return out
