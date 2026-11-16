"""阶段 6：真实多轮 LLM 引擎（本机 Ollama ``/api/chat``）。

设计纪律（对应用户「严禁简化 / 模拟 / 占位」红线）：

1. **真多轮**：走 ``/api/chat`` 的 ``messages`` 数组，把真实落库的历史
   逐条作为 user/assistant 消息送入，而不是把历史拼成一条 prompt 冒充多轮。
2. **真计量**：usage 只取本次响应里的 ``prompt_eval_count`` / ``eval_count``；
   拿不到就 ``measured=False``，绝不填估算值。
3. **失败如实**：LLM 离线 / 非 2xx / 输出不合 schema，一律抛
   ``ChatEngineError``（带登记过的错误码），绝不返回硬编码兜底答案或空数组假装成功。
4. **配置化**：超时、重试、模型、keep_alive、输出预算、修复次数全部读
   ``know_rag.config.Settings`` 与 ``ProviderService``，业务码不写字面量阈值。
5. **真实修复回路**：结构化输出解析失败时，把原始错误输出回灌给模型重出，
   次数上限读 ``schema_max_repairs``；耗尽后抛 ``AIB005``。
"""
from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, replace
from typing import Any, Callable, Iterable, Sequence

import httpx

from know_rag.ai.provider import ProviderService
from know_rag.config import Settings, get_settings

_log = logging.getLogger("know_rag.chat.engine")


@dataclass(frozen=True)
class ChatTurn:
    """一条真实对话消息。role 必须是 Ollama 认识的三种之一。"""

    role: str
    content: str

    def as_message(self) -> dict[str, str]:
        return {"role": self.role, "content": self.content}

    @classmethod
    def from_mapping(cls, raw: dict | ChatTurn) -> "ChatTurn":
        if isinstance(raw, ChatTurn):
            return raw
        return cls(str(raw.get("role") or "user"), str(raw.get("content") or ""))


@dataclass(frozen=True)
class ChatCompletion:
    """一次真实生成的完整结果。"""

    content: str
    model: str
    prompt_tokens: int | None
    completion_tokens: int | None
    raw: dict[str, Any]
    repair_count: int = 0

    @property
    def measured(self) -> bool:
        return self.prompt_tokens is not None and self.completion_tokens is not None


class ChatEngineError(Exception):
    """可预期的 LLM 链路失败。code 沿用 know_rag.errors 登记表口径。"""

    def __init__(self, code: str, message: str, *, context: dict | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.context = context or {}


_FENCE_RE = re.compile(r"^```(?:json|JSON)?\s*|\s*```$", re.MULTILINE)


def parse_json_content(text: str) -> Any:
    """把模型输出解成 JSON 对象/数组。

    真实模型偶尔会带 Markdown 代码围栏或前后解释文字；这里只做「剥离 +
    截取最外层括号」，不做内容修补（不许把半截 JSON 猜成完整对象）。
    """
    if not isinstance(text, str) or not text.strip():
        raise ValueError("模型输出为空")
    cleaned = _FENCE_RE.sub("", text).strip()
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        pass
    for open_ch, close_ch in (("{", "}"), ("[", "]")):
        start, end = cleaned.find(open_ch), cleaned.rfind(close_ch)
        if start >= 0 and end > start:
            fragment = cleaned[start : end + 1]
            try:
                return json.loads(fragment)
            except json.JSONDecodeError as exc:
                raise ValueError(f"模型输出不是合法 JSON：{exc}") from exc
    raise ValueError("模型输出里找不到 JSON 对象或数组")


class ChatEngine:
    """真实多轮调用器。可被所有阶段 6 场景复用（RAG / onboarding / refine / 节点生成）。"""

    def __init__(self, provider: ProviderService | None = None, settings: Settings | None = None):
        self.provider = provider or ProviderService()
        self.settings = settings or get_settings()

    # ── 单次真实生成 ────────────────────────────────────────────────────
    def complete(
        self,
        messages: Sequence[ChatTurn | dict],
        *,
        json_mode: bool = False,
        num_predict: int | None = None,
        temperature: float = 0.0,
    ) -> ChatCompletion:
        cfg = self.provider.config
        turns = [ChatTurn.from_mapping(m) for m in messages]
        if not turns:
            raise ChatEngineError("AIP001", "对话消息不能为空")
        if not any(t.role == "system" for t in turns):
            raise ChatEngineError("AIP001", "对话必须包含 system 提示词")
        if cfg.kind == "openai":
            return self._complete_openai(turns, json_mode=json_mode,
                                         num_predict=num_predict, temperature=temperature)
        payload: dict[str, Any] = {
            "model": cfg.chat_model,
            "messages": [t.as_message() for t in turns],
            "stream": False,
            "keep_alive": cfg.keep_alive_s,
            "options": {
                "temperature": temperature,
                "num_predict": int(num_predict or self.settings.ctx_output_reserve),
            },
        }
        if json_mode:
            payload["format"] = "json"

        def _call() -> dict:
            with httpx.Client(trust_env=False, timeout=cfg.llm_timeout_s) as client:
                response = client.post(cfg.base_url + "/api/chat", json=payload)
            self.provider.classify(response)
            response.raise_for_status()
            return response.json()

        try:
            raw = self.provider.retry(_call, kind="chat")
        except httpx.TimeoutException as exc:
            raise ChatEngineError("AIF001", f"本地 LLM 调用超时：{exc}") from exc
        except Exception as exc:
            raise ChatEngineError(
                "AIF002", f"本地 LLM 调用失败：{exc}",
                context={"model": cfg.chat_model, "baseUrl": cfg.base_url},
            ) from exc

        content = ((raw.get("message") or {}).get("content") or "")
        if not isinstance(content, str) or not content.strip():
            raise ChatEngineError(
                "AIF002", "本地 LLM 返回了空内容，未生成任何回答",
                context={"model": cfg.chat_model},
            )
        prompt_tokens = raw.get("prompt_eval_count")
        completion_tokens = raw.get("eval_count")
        return ChatCompletion(
            content=content.strip(),
            model=cfg.chat_model,
            prompt_tokens=int(prompt_tokens) if isinstance(prompt_tokens, (int, float)) else None,
            completion_tokens=int(completion_tokens) if isinstance(completion_tokens, (int, float)) else None,
            raw=raw,
        )

    # ── OpenAI 兼容通道（外部 API；密钥只进内存）────────────────────────
    def _complete_openai(
        self,
        turns: list[ChatTurn],
        *,
        json_mode: bool,
        num_predict: int | None,
        temperature: float,
    ) -> ChatCompletion:
        cfg = self.provider.config
        payload: dict[str, Any] = {
            "model": cfg.chat_model,
            "messages": [t.as_message() for t in turns],
            "stream": False,
            "temperature": temperature,
            "max_tokens": int(num_predict or self.settings.ctx_output_reserve),
        }
        if json_mode:
            # 实测（agnes-2.5-flash）：response_format={"type":"json_object"} 生效；
            # 不支持该字段的服务会 4xx，按 AIF002 如实暴露，不静默降级。
            payload["response_format"] = {"type": "json_object"}
        headers = {
            "Authorization": f"Bearer {cfg.api_key}",
            "Content-Type": "application/json",
        }

        def _call() -> dict:
            with httpx.Client(trust_env=False, timeout=cfg.llm_timeout_s) as client:
                response = client.post(cfg.base_url + "/chat/completions",
                                       json=payload, headers=headers)
            self.provider.classify(response)
            response.raise_for_status()
            return response.json()

        try:
            raw = self.provider.retry(_call, kind="chat")
        except httpx.TimeoutException as exc:
            raise ChatEngineError("AIF001", f"外部 LLM 调用超时：{exc}") from exc
        except Exception as exc:
            raise ChatEngineError(
                "AIF002", f"外部 LLM 调用失败：{exc}",
                context={"model": cfg.chat_model, "baseUrl": cfg.base_url},
            ) from exc

        choices = raw.get("choices") or []
        content = ((choices[0].get("message") or {}).get("content") if choices else None)
        if not isinstance(content, str) or not content.strip():
            raise ChatEngineError(
                "AIF002", "外部 LLM 返回了空内容，未生成任何回答",
                context={"model": cfg.chat_model},
            )
        usage = raw.get("usage") or {}
        prompt_tokens = usage.get("prompt_tokens")
        completion_tokens = usage.get("completion_tokens")
        return ChatCompletion(
            content=content.strip(),
            model=cfg.chat_model,
            prompt_tokens=int(prompt_tokens) if isinstance(prompt_tokens, (int, float)) else None,
            completion_tokens=int(completion_tokens) if isinstance(completion_tokens, (int, float)) else None,
            raw=raw,
        )

    # ── 结构化输出 + 真实修复回路 ───────────────────────────────────────
    def complete_json(
        self,
        messages: Sequence[ChatTurn | dict],
        *,
        validator: Callable[[Any], str | None] | None = None,
        num_predict: int | None = None,
    ) -> tuple[Any, ChatCompletion]:
        """返回 (已校验的 JSON, 最终一次生成结果)。

        validator 返回 None 表示通过，返回字符串表示「哪里不合规」，会被
        作为修复提示回灌给模型。修复次数用尽抛 AIB005——不把脏输出当成功。
        """
        budget = int(self.settings.schema_max_repairs) + 1
        turns: list[ChatTurn | dict] = list(messages)
        last_problem = ""
        for attempt in range(budget):
            comp = self.complete(turns, json_mode=True, num_predict=num_predict)
            problem: str | None = None
            data: Any = None
            try:
                data = parse_json_content(comp.content)
            except ValueError as exc:
                problem = str(exc)
            if problem is None and validator is not None:
                try:
                    problem = validator(data)
                except Exception as exc:  # validator 自身出错也必须如实暴露
                    problem = f"输出校验器异常：{exc}"
            if problem is None:
                return data, replace(comp, repair_count=attempt)
            last_problem = problem
            _log.warning("chat.json_repair attempt=%s problem=%s", attempt + 1, problem)
            if attempt + 1 >= budget:
                break
            turns = [
                *turns,
                ChatTurn("assistant", comp.content),
                ChatTurn("user", (
                    "上一次输出没有通过校验，原因如下：\n"
                    f"{problem}\n"
                    "请只重新输出一个合法的 JSON 对象/数组，修正上述问题，"
                    "不要解释、不要 Markdown 代码块，也不要编造材料之外的信息。"
                )),
            ]
        raise ChatEngineError(
            "AIB005", "模型输出不符合约定结构，修复回路已耗尽；本次未产出任何结果",
            context={"attempts": budget, "lastProblem": last_problem},
        )

    def describe(self) -> dict:
        return {"engine": f"{self.provider.config.kind}-chat", **self.provider.describe()}


def turns(*items: tuple[str, str] | ChatTurn) -> list[ChatTurn]:
    """小工具：``turns(("system", "..."), ("user", "..."))``。"""
    out: list[ChatTurn] = []
    for item in items:
        if isinstance(item, ChatTurn):
            out.append(item)
        else:
            out.append(ChatTurn(item[0], item[1]))
    return out


__all__ = [
    "ChatTurn", "ChatCompletion", "ChatEngine", "ChatEngineError",
    "parse_json_content", "turns",
]
