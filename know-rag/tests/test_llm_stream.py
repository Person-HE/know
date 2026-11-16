"""ChatModel.stream 的验收：SSE 解析、只重试首块之前、断流如实上抛。

用 httpx.MockTransport 起假端点，全程不碰真机——流式语义的错（半段重发）
是最难在真机上复现的，必须在桩上钉死。
"""

from __future__ import annotations

from collections.abc import AsyncIterator

import httpx
import pytest

from know_rag.config import Settings
from know_rag.domain.types import ChatMessage
from know_rag.errors import ExternalFailureError
from know_rag.llm.ollama_chat import OllamaChatModel


def _sse_body(*pieces: str) -> str:
    out = "".join(
        f'data: {{"choices":[{{"delta":{{"content":"{p}"}}}}]}}\n\n' for p in pieces
    )
    return out + "data: [DONE]\n\n"


def _mk_model(handler: httpx.MockTransport) -> OllamaChatModel:
    settings = Settings(
        ollama_base_url="http://test",
        chat_model="stub",
        llm_max_retries=2,
        ai_timeout_ms=1000,
    )
    client = httpx.AsyncClient(
        base_url="http://test/v1", transport=httpx.MockTransport(handler)
    )
    return OllamaChatModel(settings=settings, client=client)


@pytest.fixture(autouse=True)
def _fast_retry(monkeypatch: pytest.MonkeyPatch) -> None:
    """退避等待不进测试计时：测的是重试决策，不是 sleep 的秒数。"""

    async def _noop(_seconds: float) -> None:
        return None

    monkeypatch.setattr("know_rag.llm.ollama_chat.asyncio.sleep", _noop)


async def test_stream_parses_sse_and_stops_at_done() -> None:
    body = (
        "event: ping\n\n"  # 非 data 行必须跳过
        + _sse_body("你", "好")
    )

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path.endswith("/chat/completions")
        return httpx.Response(200, text=body)

    model = _mk_model(handler)
    pieces = [p async for p in model.stream([ChatMessage(role="user", content="hi")])]
    assert pieces == ["你", "好"]


async def test_stream_retries_before_first_chunk_then_succeeds() -> None:
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] == 1:
            raise httpx.ConnectError("refused")
        return httpx.Response(200, text=_sse_body("你", "好"))

    model = _mk_model(handler)
    pieces = [p async for p in model.stream([ChatMessage(role="user", content="hi")])]
    assert pieces == ["你", "好"]
    assert calls["n"] == 2


async def test_stream_mid_stream_break_raises_not_retries() -> None:
    # 首块已到，客户端已看到半段答案：重发=让用户看答案说两遍。只能上抛。
    calls = {"n": 0}

    async def flaky_body() -> AsyncIterator[bytes]:
        yield 'data: {"choices":[{"delta":{"content":"你"}}]}\n\n'.encode()
        raise httpx.ReadError("连接中断")

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(200, content=flaky_body())

    model = _mk_model(handler)
    with pytest.raises(ExternalFailureError) as ei:
        _ = [p async for p in model.stream([ChatMessage(role="user", content="hi")])]
    assert ei.value.code == "AIF002"
    assert "中途断开" in ei.value.message
    assert calls["n"] == 1  # 断流后没有第二次请求


async def test_stream_retries_exhausted_raises_aif002() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    model = _mk_model(handler)
    with pytest.raises(ExternalFailureError) as ei:
        _ = [p async for p in model.stream([ChatMessage(role="user", content="hi")])]
    assert ei.value.code == "AIF002"
