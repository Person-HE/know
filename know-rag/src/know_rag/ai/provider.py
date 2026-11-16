"""AI Provider 服务：模型发现 + 配置化超时/重试/批量参数。

所有阈值只读 ``know_rag.config.Settings``，业务码里不出现字面量超时或批大小。
重试纪律与 TS 规范一致：只有超时、429、5xx 重试；4xx 立即失败。
"""
from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from typing import Any, Callable, TypeVar

from know_rag.config import Settings, get_settings

_log = logging.getLogger("know_rag.ai.provider")
T = TypeVar("T")


@dataclass(frozen=True)
class ProviderConfig:
    base_url: str
    chat_model: str
    embed_model: str
    llm_timeout_s: float
    embed_timeout_s: float
    llm_max_retries: int
    embed_max_retries: int
    embed_batch_size: int
    embed_gap_ms: int
    keep_alive_s: int
    # chat 通道后端："ollama"（/api/chat）或 "openai"（OpenAI 兼容 /chat/completions）
    kind: str = "ollama"
    api_key: str = ""   # openai 后端必填；只进内存，绝不写日志

    @classmethod
    def from_settings(cls, s: Settings | None = None) -> "ProviderConfig":
        s = s or get_settings()
        if s.ai_provider == "openai":
            if not s.openai_base_url or not s.openai_api_key or not s.openai_chat_model:
                raise ProviderConfigError(
                    "ai_provider=openai 需要 KNOW_OPENAI_BASE_URL / KNOW_OPENAI_API_KEY / "
                    "KNOW_OPENAI_CHAT_MODEL 三项齐全（密钥只放 .env 或环境变量）"
                )
            return cls(
                base_url=s.openai_base_url.rstrip("/"),
                chat_model=s.openai_chat_model,
                embed_model=s.embed_model,
                llm_timeout_s=s.ai_timeout_ms / 1000.0,
                embed_timeout_s=s.embed_timeout_ms / 1000.0,
                llm_max_retries=s.llm_max_retries,
                embed_max_retries=s.embed_max_retries,
                embed_batch_size=s.embed_batch_size_eff,
                embed_gap_ms=s.embed_gap_ms_eff,
                keep_alive_s=s.keep_alive_s,
                kind="openai",
                api_key=s.openai_api_key,
            )
        return cls(
            base_url=s.ollama_base_url.rstrip("/"),
            chat_model=s.chat_model,
            embed_model=s.embed_model,
            llm_timeout_s=s.ai_timeout_ms / 1000.0,
            embed_timeout_s=s.embed_timeout_ms / 1000.0,
            llm_max_retries=s.llm_max_retries,
            embed_max_retries=s.embed_max_retries,
            embed_batch_size=s.embed_batch_size_eff,
            embed_gap_ms=s.embed_gap_ms_eff,
            keep_alive_s=s.keep_alive_s,
        )


class RetryableError(Exception):
    """只有这类失败才重试（超时 / 429 / 5xx / 传输中断）。"""


class ProviderConfigError(Exception):
    """配置不完整/互相矛盾；启动即暴露，绝不带着缺配置的假设往下跑。"""


class ProviderService:
    def __init__(self, config: ProviderConfig | None = None):
        self.config = config or ProviderConfig.from_settings()

    def models(self) -> list[str]:
        """真实读取模型清单；服务离线时返回空列表，不猜。

        - ollama → GET /api/tags
        - openai 兼容 → GET /models（Bearer 认证）
        timeout 不能设 1s：服务冷启动 / 首次列模型常超过 1 秒，
        超时会被吞成「没有模型」的假阴性，进而得出「本机未安装模型」这种错判。
        """
        import httpx

        headers = {}
        if self.config.kind == "openai":
            path = "/models"
            headers["Authorization"] = f"Bearer {self.config.api_key}"
        else:
            path = "/api/tags"

        try:
            with httpx.Client(trust_env=False, timeout=8.0) as c:
                r = c.get(self.config.base_url + path, headers=headers)
            if r.status_code != 200:
                return []
            data = r.json()
            if self.config.kind == "openai":
                return [str(m.get("id", "")) for m in data.get("data", [])]
            return [str(m.get("name", "")) for m in data.get("models", [])]
        except Exception as exc:
            _log.debug("provider.tags_failed kind=%s cause=%s", self.config.kind, exc)
            return []

    def has_model(self, model: str) -> bool:
        base = model.split(":")[0]
        return any(n == model or n.split(":")[0] == base for n in self.models())

    def retry(self, fn: Callable[[], T], *, kind: str = "chat") -> T:
        """按配置重试。非重试型异常（4xx）立即上抛，绝不静默吞掉。"""
        max_retries = (self.config.llm_max_retries if kind == "chat"
                       else self.config.embed_max_retries)
        last: Exception | None = None
        for attempt in range(max_retries + 1):
            try:
                return fn()
            except RetryableError as exc:
                last = exc
                if attempt >= max_retries:
                    break
                delay = min(0.5 * (2 ** attempt), 4.0)
                _log.warning("provider.retry kind=%s attempt=%s delay=%.1fs cause=%s",
                             kind, attempt + 1, delay, exc)
                time.sleep(delay)
            except Exception as exc:
                _log.debug("provider.non_retryable kind=%s cause=%s", kind, exc)
                raise
        raise last  # type: ignore[misc]

    @staticmethod
    def classify(response: Any) -> None:
        """把 httpx 响应映射成可重试/不可重试语义。"""
        if response.status_code == 429 or response.status_code >= 500:
            raise RetryableError(f"upstream {response.status_code}")
        if response.status_code >= 400:
            response.raise_for_status()

    def describe(self) -> dict:
        c = self.config
        return {
            "kind": c.kind,
            "baseUrl": c.base_url,
            "chatModel": c.chat_model,
            "embedModel": c.embed_model,
            "llmTimeoutMs": int(c.llm_timeout_s * 1000),
            "embedTimeoutMs": int(c.embed_timeout_s * 1000),
            "llmMaxRetries": c.llm_max_retries,
            "embedMaxRetries": c.embed_max_retries,
            "embedBatchSize": c.embed_batch_size,
            "embedGapMs": c.embed_gap_ms,
            "keepAliveS": c.keep_alive_s,
        }


__all__ = ["ProviderConfig", "ProviderConfigError", "ProviderService", "RetryableError"]
