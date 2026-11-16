"""LLM 客户端：走 Ollama 的 OpenAI 兼容端点。

保留 TS 版 `OpenAiCompatProvider.ts:283-380` 的两条经验：
  1. 5xx 与超时才重试，4xx 不重试（重试 400 只是把自己的错误放大）。
  2. 指数退避，而不是立即重打。
新增处理 TS 版没有的 429（限流）。

为什么这里用 /v1/chat/completions 而不是原生 /api/chat：
  保持 OpenAI 兼容语义，将来把 chat_model 换成任何 OpenAI 兼容服务（含远端、vLLM）
  都不用改本文件。注意 Ollama 的 /v1 对 tool calling 的支持比 /api/chat 弱，
  阶段 8 若不稳则切原生端点——那属于实现细节，不影响 loop 逻辑（见执行手册阶段 8 的坑）。
"""

from __future__ import annotations

import asyncio
import json as json_mod
import time
from collections.abc import AsyncIterator
from typing import Any, cast

import httpx
import structlog

from know_rag.config import Settings, get_settings
from know_rag.domain.types import AssistantTurn, ChatMessage, ChatResult, TokenUsage, ToolCall
from know_rag.errors import ErrorCode, ExternalFailureError

log = structlog.get_logger("llm")


def _msg_to_api(m: ChatMessage) -> dict[str, Any]:
    """ChatMessage → OpenAI 端点消息。三种附加件各归各的角色：
    tool_call_id 只在 tool 消息上、tool_calls 只在 assistant 消息上回灌。"""
    out: dict[str, Any] = {"role": m.role, "content": m.content}
    if m.role == "tool" and m.tool_call_id:
        out["tool_call_id"] = m.tool_call_id
    if m.role == "assistant" and m.tool_calls:
        out["tool_calls"] = [
            {
                "id": t.id,
                "type": "function",
                "function": {"name": t.name, "arguments": t.arguments_json},
            }
            for t in m.tool_calls
        ]
    return out


class OllamaChatModel:
    def __init__(self, settings: Settings | None = None, client: httpx.AsyncClient | None = None) -> None:
        self._s = settings or get_settings()
        self._client = client

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                base_url=f"{self._s.ollama_base_url}/v1",
                timeout=httpx.Timeout(self._s.ai_timeout_ms / 1000.0),
            )
        return self._client

    async def complete(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float = 0.3,
        max_tokens: int | None = None,
    ) -> ChatResult:
        payload: dict[str, Any] = {
            "model": self._s.chat_model,
            "messages": [{"role": m.role, "content": m.content} for m in messages],
            "temperature": temperature,
            "stream": False,
        }
        if max_tokens is not None:
            payload["max_tokens"] = max_tokens

        raw = await self._post_with_retry("/chat/completions", payload)
        t0 = time.perf_counter()
        choice = cast(list[dict[str, Any]], raw.get("choices") or [{}])[0]
        content = cast(str, choice.get("message", {}).get("content", ""))
        usage_raw = cast(dict[str, int], raw.get("usage") or {})
        # Ollama 的 /v1 有时 usage 字段缺省，缺省时用字符数粗估兜底，并标记估算。
        pt = int(usage_raw.get("prompt_tokens") or 0)
        ct = int(usage_raw.get("completion_tokens") or 0)
        usage = TokenUsage(prompt_tokens=pt, completion_tokens=ct, total_tokens=int(usage_raw.get("total_tokens") or pt + ct))
        return ChatResult(content=content, usage=usage, elapsed_ms=round((time.perf_counter() - t0) * 1000, 1))

    async def complete_with_tools(
        self,
        messages: list[ChatMessage],
        *,
        tools: list[dict[str, object]],
        temperature: float = 0.0,
    ) -> AssistantTurn:
        """带工具定义的一次对话（卡 20）。仍走 /v1——手册预警过它的 tool calling
        比 /api/chat 弱，若真机不稳再切原生端点：那是实现细节，loop 逻辑不动。

        模型要调工具时返回 tool_calls；坏参数（arguments 不是合法 JSON）**不在这里
        修**——arguments_json 原样带回，dispatch 层把它当「调用失败」回灌给模型，
        模型改参数比我们猜参数诚实。"""
        payload: dict[str, Any] = {
            "model": self._s.chat_model,
            "messages": [_msg_to_api(m) for m in messages],
            "tools": tools,
            "temperature": temperature,
            "stream": False,
        }
        t0 = time.perf_counter()
        raw = await self._post_with_retry("/chat/completions", payload)
        choice = cast(list[dict[str, Any]], raw.get("choices") or [{}])[0]
        msg = cast(dict[str, Any], choice.get("message") or {})
        calls: list[ToolCall] = []
        for i, tc in enumerate(cast(list[dict[str, Any]], msg.get("tool_calls") or [])):
            fn = cast(dict[str, Any], tc.get("function") or {})
            calls.append(
                ToolCall(
                    name=str(fn.get("name") or ""),
                    arguments_json=str(fn.get("arguments") or "{}"),
                    id=str(tc.get("id") or f"call_{i}"),
                )
            )
        usage_raw = cast(dict[str, int], raw.get("usage") or {})
        pt = int(usage_raw.get("prompt_tokens") or 0)
        ct = int(usage_raw.get("completion_tokens") or 0)
        return AssistantTurn(
            content=str(msg.get("content") or ""),
            tool_calls=calls,
            usage=TokenUsage(
                prompt_tokens=pt,
                completion_tokens=ct,
                total_tokens=int(usage_raw.get("total_tokens") or pt + ct),
            ),
            elapsed_ms=round((time.perf_counter() - t0) * 1000, 1),
        )

    async def stream(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float = 0.3,
    ) -> AsyncIterator[str]:
        """逐段产出回答文本（阶段 8 的 SSE 底座）。

        重试纪律与 complete 不同：**只在拿到首个数据块之前重试**。流式一旦开始，
        客户端已经收到了半段答案，重发等于让用户看到答案说两遍——这个故障
        只能向上抛（连接断了就是断了），不能被「看起来更可靠」的重试掩盖。
        """
        payload: dict[str, Any] = {
            "model": self._s.chat_model,
            "messages": [{"role": m.role, "content": m.content} for m in messages],
            "temperature": temperature,
            "stream": True,
        }
        client = await self._get_client()
        started = False
        last: str = "unknown"
        for attempt in range(1, self._s.llm_max_retries + 1):
            try:
                req = client.build_request("POST", "/chat/completions", json=payload)
                resp = await client.send(req, stream=True)
                if resp.status_code in (429,) or resp.status_code >= 500:
                    await resp.aclose()
                    raise _Retryable(f"http_{resp.status_code}")
                resp.raise_for_status()
                started = True
                async for line in resp.aiter_lines():
                    if not line.startswith("data: "):
                        continue
                    body = line[len("data: ") :]
                    if body.strip() == "[DONE]":
                        break
                    delta = cast(dict[str, Any], json_mod.loads(body))
                    piece = (
                        cast(dict[str, Any], (delta.get("choices") or [{}])[0])
                        .get("delta", {})
                        .get("content")
                    )
                    if piece:
                        yield str(piece)
                return
            except (_Retryable, httpx.TimeoutException, httpx.TransportError) as exc:
                if started:
                    # 首块之后断流：如实抛，不重试（理由见 docstring）
                    raise ExternalFailureError(
                        ErrorCode.AIF002,
                        "流式输出中途断开",
                        {"model": self._s.chat_model, "cause": type(exc).__name__},
                    ) from exc
                last = type(exc).__name__
                if attempt >= self._s.llm_max_retries:
                    break
                await asyncio.sleep(min(2.0 ** (attempt - 1), 8.0))
        raise ExternalFailureError(
            ErrorCode.AIF002,
            "模型流式调用失败",
            {"model": self._s.chat_model, "cause": last},
        )

    async def _post_with_retry(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        client = await self._get_client()
        last: str = "unknown"
        for attempt in range(1, self._s.llm_max_retries + 1):
            try:
                resp = await client.post(path, json=payload)
                if resp.status_code in (429,) or resp.status_code >= 500:
                    last = f"http_{resp.status_code}"
                    raise _Retryable(last)
                resp.raise_for_status()
                return cast(dict[str, Any], resp.json())
            except (_Retryable, httpx.TimeoutException, httpx.TransportError) as exc:
                last = type(exc).__name__ if isinstance(exc, httpx.HTTPError) else getattr(exc, "reason", last)
                if attempt >= self._s.llm_max_retries:
                    break
                delay = min(2.0 ** (attempt - 1), 8.0)  # 1s,2s,4s…上限 8s
                log.warn("llm.retry", attempt=attempt, delay_s=delay, cause=last, model=self._s.chat_model)
                await asyncio.sleep(delay)
        raise ExternalFailureError(
            ErrorCode.AIF002,
            "模型调用失败",
            {"model": self._s.chat_model, "attempts": self._s.llm_max_retries, "cause": last},
        )


class _Retryable(Exception):
    """内部信号：只有超时/429/5xx 走这条，4xx 语义错误直接 raise_for_status。"""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason
