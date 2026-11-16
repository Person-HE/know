"""卡 18：结构化输出与失败修复回路。

这个文件是 schemas.py 的**重写验收标准**（卡 18 是本人的第 7 处手写目标）。
判据不在「能不能解析 JSON」，在四条纪律：
①非法输出绝不返回 None、绝不原样兜底；②修复消息带错误项**且先回灌上一轮原文**；
③耗尽后抛 AIB005 且 detail 带原始输出；④attempts / repair_triggered / 累计 usage
必须带回来——没有这三个字段，「修复率与收益同表」就只是口号。
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator

import pytest
from pydantic import BaseModel, Field, ValidationError

from know_rag.domain.types import ChatMessage, ChatResult, TokenUsage
from know_rag.errors import ErrorCode
from know_rag.prompts.schemas import (
    OutputMalformedError,
    RagAnswer,
    complete_structured,
    extract_json_block,
)


class FakeChat:
    """按队列吐出预设内容，并记下每次收到的完整 messages。

    记账是这张假件的全部意义：修复回路的正确性不看返回值，看**第二轮喂了什么**。
    """

    def __init__(self, contents: list[str], *, per_call_tokens: tuple[int, int] = (10, 20)) -> None:
        self.contents = list(contents)
        self.per_call_tokens = per_call_tokens
        self.calls: list[list[ChatMessage]] = []

    async def complete(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float = 0.3,
        max_tokens: int | None = None,
    ) -> ChatResult:
        self.calls.append(list(messages))
        content = self.contents.pop(0)
        p, c = self.per_call_tokens
        return ChatResult(
            content=content,
            usage=TokenUsage(prompt_tokens=p, completion_tokens=c, total_tokens=p + c),
            elapsed_ms=1.0,
        )

    async def stream(
        self, messages: list[ChatMessage], *, temperature: float = 0.3
    ) -> AsyncIterator[str]:
        raise AssertionError("本卡不涉及流式（阶段 8 的 harness 才用 stream）")
        yield ""  # pragma: no cover


GOOD = '{"answerable": true, "answer": "看资料 [1]", "citations": [1]}'
BAD_MISSING_FIELD = '{"answer": "只有答案", "citations": [1]}'
BAD_NOT_JSON = "我认为答案在资料一里，无需引用。"


def _msgs() -> list[ChatMessage]:
    return [ChatMessage(role="system", content="规则"), ChatMessage(role="user", content="问题")]


# ── extract_json_block：只取候选，不修语法 ────────────────────────────


def test_extract_bare_json() -> None:
    assert json.loads(extract_json_block(GOOD)) == {
        "answerable": True,
        "answer": "看资料 [1]",
        "citations": [1],
    }


def test_extract_from_fence_and_prose() -> None:
    raw = "好的，这是我的判断：\n```json\n" + GOOD + "\n```\n以上。"
    assert json.loads(extract_json_block(raw))["answerable"] is True


def test_extract_keeps_object_whose_value_contains_braces() -> None:
    """answer 里合法地带有 `{`（引用代码）——非字符串感知的正则会在这里收口，
    把一个能救的 JSON 判死，白烧一轮修复。这条测的就是那类正则的失败面。"""
    raw = '{"answerable": true, "answer": "配置写成 {k: v} 形式 [2]", "citations": [2]}'
    got = extract_json_block(raw)
    assert json.loads(got)["citations"] == [2]


def test_extract_nested_object() -> None:
    raw = '外层噪声 {"a": {"b": {"c": 1}}} 尾部噪声'
    assert json.loads(extract_json_block(raw)) == {"a": {"b": {"c": 1}}}


def test_extract_returns_original_when_no_object() -> None:
    """取不到就原样交给 pydantic 判死，不在这里美化——被美化过的成功比失败更危险。"""
    assert extract_json_block(BAD_NOT_JSON) == BAD_NOT_JSON


# ── schema 本身的两处宽松/严格 ────────────────────────────────────────


def test_rag_answer_extra_field_does_not_trigger_repair() -> None:
    """模型多吐字段是常态（"reasoning": "..."）。为它重出一轮等于花钱买噪声，
    所以 extra 走 pydantic 默认 ignore；required 字段缺一个才修。"""
    raw = '{"answerable": false, "answer": "", "citations": [], "confidence": 0.2}'
    v = RagAnswer.model_validate_json(extract_json_block(raw))
    assert v.answerable is False


def test_rag_answer_citations_default_is_empty_list() -> None:
    v = RagAnswer.model_validate_json('{"answerable": true, "answer": "a"}')
    assert v.citations == []


def test_wrong_type_for_citations_is_a_validation_error() -> None:
    with pytest.raises(ValidationError):
        RagAnswer.model_validate_json('{"answerable": true, "answer": "a", "citations": "1"}')


# ── 一次过 ────────────────────────────────────────────────────────────


async def test_first_try_success_has_no_repair_cost() -> None:
    chat = FakeChat([GOOD])
    r = await complete_structured(chat=chat, messages=_msgs(), schema=RagAnswer)
    assert r.attempts == 1
    assert r.repair_triggered is False
    assert r.value.citations == [1]
    assert r.usage.total_tokens == 30  # 没有修复就不该翻倍
    assert len(chat.calls) == 1


async def test_fenced_output_counts_as_first_try() -> None:
    chat = FakeChat(["```json\n" + GOOD + "\n```"])
    r = await complete_structured(chat=chat, messages=_msgs(), schema=RagAnswer)
    assert r.attempts == 1 and r.repair_triggered is False


# ── 修复回路 ──────────────────────────────────────────────────────────


async def test_repair_then_success_records_cost_and_messages() -> None:
    chat = FakeChat([BAD_MISSING_FIELD, GOOD])
    r = await complete_structured(chat=chat, messages=_msgs(), schema=RagAnswer, max_repairs=1)
    assert r.attempts == 2
    assert r.repair_triggered is True
    # 成本账：两轮 prompt+completion 都累计，「修复≈输出翻倍」要能从数字上看出来
    assert r.usage.total_tokens == 60
    assert r.usage.completion_tokens == 40

    second = chat.calls[1]
    assert second[0].role == "system" and second[1].role == "user"  # 原上下文没丢
    assert second[2].role == "assistant" and second[2].content == BAD_MISSING_FIELD
    assert second[3].role == "user"
    assert "你的输出不符合 schema" in second[3].content  # 修复话术来自登记过的模板
    assert "answerable" in second[3].content  # 逐字段错误项真回灌了


async def test_repair_injects_previous_raw_before_the_error() -> None:
    """顺序是设计不是随手：只给错误不给原文，模型会把它以为「已经交卷」的内容
    当没发生过，于是复述同一份坏 JSON——修复率上去、成功率不动。"""
    chat = FakeChat([BAD_NOT_JSON, GOOD])
    r = await complete_structured(chat=chat, messages=_msgs(), schema=RagAnswer, max_repairs=2)
    assert r.attempts == 2
    prev = chat.calls[1][-2]
    err = chat.calls[1][-1]
    assert prev.content == BAD_NOT_JSON and err.role == "user"
    assert chat.calls[1].index(prev) < chat.calls[1].index(err)


async def test_two_repairs_when_max_repairs_is_two() -> None:
    chat = FakeChat([BAD_MISSING_FIELD, BAD_MISSING_FIELD, GOOD])
    r = await complete_structured(chat=chat, messages=_msgs(), schema=RagAnswer, max_repairs=2)
    assert r.attempts == 3 and len(chat.calls) == 3


async def test_extra_output_tokens_counts_only_repair_rounds() -> None:
    """gate 4 的口径：额外成本 = 修复轮的输出，不是总输出。
    一次过时它必须是算出来的 0，不能靠默认值蒙混。"""
    ok = await complete_structured(chat=FakeChat([GOOD]), messages=_msgs(), schema=RagAnswer)
    assert ok.extra_output_tokens == 0

    fixed = await complete_structured(
        chat=FakeChat([BAD_MISSING_FIELD, GOOD]), messages=_msgs(), schema=RagAnswer
    )
    assert fixed.extra_output_tokens == 20  # 只有第 2 轮的 completion 计入


# ── 耗尽后的显式失败 ──────────────────────────────────────────────────


async def test_exhausted_raises_malformed_with_raw_and_errors() -> None:
    chat = FakeChat([BAD_MISSING_FIELD, BAD_MISSING_FIELD])
    with pytest.raises(OutputMalformedError) as exc:
        await complete_structured(chat=chat, messages=_msgs(), schema=RagAnswer, max_repairs=1)
    e = exc.value
    assert e.code == ErrorCode.AIB005
    assert e.raw == BAD_MISSING_FIELD  # 没有原始输出就无法排查「模型到底说了什么」
    assert e.detail["attempts"] == 2
    assert any("answerable" in json.dumps(x, ensure_ascii=False) for x in e.errors)
    assert len(chat.calls) == 2  # 1 次原始 + 1 次修复，不多烧


async def test_max_repairs_zero_means_single_shot() -> None:
    """允许把修复关掉：某些链路（批量重建摘要）宁可直接失败也不要翻倍成本。"""
    chat = FakeChat([BAD_MISSING_FIELD])
    with pytest.raises(OutputMalformedError):
        await complete_structured(chat=chat, messages=_msgs(), schema=RagAnswer, max_repairs=0)
    assert len(chat.calls) == 1


async def test_never_returns_none_on_failure() -> None:
    """TS 版的病：正则捞 JSON 失败返回 None，上层当「无关系」处理。
    「无关系」和「输出坏了」是两个事实——这里用抛异常保证两者不可能混淆。"""
    chat = FakeChat([BAD_NOT_JSON])
    with pytest.raises(OutputMalformedError):
        await complete_structured(chat=chat, messages=_msgs(), schema=RagAnswer, max_repairs=0)


async def test_default_max_repairs_comes_from_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    from know_rag.config import Settings
    from know_rag.prompts import schemas

    monkeypatch.setattr(schemas, "get_settings", lambda: Settings(schema_max_repairs=2))
    chat = FakeChat([BAD_MISSING_FIELD, BAD_MISSING_FIELD, GOOD])
    r = await complete_structured(chat=chat, messages=_msgs(), schema=RagAnswer)
    assert r.attempts == 3


# ── 自定义 schema：complete_structured 不绑死 RagAnswer ────────────────


class Pair(BaseModel):
    a: int
    tags: list[str] = Field(default_factory=list)


async def test_works_with_any_pydantic_schema() -> None:
    chat = FakeChat(['{"a": 3, "tags": ["x"]}'])
    r = await complete_structured(chat=chat, messages=_msgs(), schema=Pair)
    assert isinstance(r.value, Pair)
    assert r.value.a == 3
