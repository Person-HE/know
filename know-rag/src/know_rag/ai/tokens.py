"""真实 token 计数：只向模型自己的 tokenizer 要数，绝不使用 ``len//4``。

本机 Ollama 实测（2026-11-11）：
  * ``POST /api/tokenize`` → 404（当前版本不支持）
  * ``POST /api/embed``    → 返回 ``prompt_eval_count``（bge-m3 真实分词数）
  * ``POST /api/generate`` with ``num_predict=1`` → 返回 ``prompt_eval_count``
    （qwen2.5:7b 真实分词数，且带 prompt 模板开销）

因此实现按能力探测的链路：tokenize → 对应模型的真实 eval 端点 → 明确 unavailable。
任何一步失败都如实返回 ``available=False``，不填默认估算值。
"""
from __future__ import annotations

import hashlib
import logging
import threading
import time
from dataclasses import dataclass

from know_rag.ai.provider import ProviderService

_log = logging.getLogger("know_rag.ai.tokens")


@dataclass(frozen=True)
class TokenCount:
    tokens: int | None
    available: bool
    method: str
    model: str
    reason: str = ""
    cached: bool = False
    batches: int = 0

    def as_dict(self) -> dict:
        return {
            "tokens": self.tokens, "available": self.available,
            "method": self.method, "model": self.model,
            "reason": self.reason, "cached": self.cached, "batches": self.batches,
        }


class TokenCounter:
    def __init__(self, provider: ProviderService | None = None, cache_ttl_s: float = 900.0):
        self.provider = provider or ProviderService()
        self.cache_ttl_s = cache_ttl_s
        self._cache: dict[tuple, tuple[float, TokenCount]] = {}
        self._lock = threading.Lock()
        self._tokenize_supported: bool | None = None

    # ── 单段文本 ──────────────────────────────────────────────────────────
    def count(self, text: str, *, model: str | None = None,
              kind: str = "chat") -> TokenCount:
        cfg = self.provider.config
        model = model or (cfg.embed_model if kind == "embed" else cfg.chat_model)
        if not text:
            return TokenCount(0, True, "empty_text", model)
        key = (model, kind, hashlib.sha256(text.encode("utf-8")).hexdigest())
        with self._lock:
            hit = self._cache.get(key)
            if hit and time.monotonic() - hit[0] < self.cache_ttl_s:
                c = hit[1]
                return TokenCount(c.tokens, c.available, c.method, c.model,
                                  c.reason, True, c.batches)
        result = self._count_uncached(text, model, kind)
        with self._lock:
            self._cache[key] = (time.monotonic(), result)
        return result

    def _count_uncached(self, text: str, model: str, kind: str) -> TokenCount:
        # 1) 新版 Ollama 的专用 tokenize 端点（本机为 404，仍保留能力探测）
        n = self._try_tokenize(text, model)
        if n is not None:
            return TokenCount(n, True, "ollama./api/tokenize", model)
        # 2) 用**该模型自己**的真实 eval 计数
        n = (self._try_embed_eval([text], model)[0] if kind == "embed"
             else self._try_generate_eval(text, model))
        if n is not None:
            method = ("ollama./api/embed.prompt_eval_count" if kind == "embed"
                      else "ollama./api/generate.prompt_eval_count")
            return TokenCount(n, True, method, model)
        return TokenCount(None, False, "unavailable", model,
                          "本机 Ollama 不提供该模型的 token 计数能力，未估算、未填默认值")

    # ── 多段文本（真实分块的 token 总数）──────────────────────────────────
    def count_many(self, texts: list[str], *, model: str | None = None,
                   batch_size: int | None = None) -> TokenCount:
        cfg = self.provider.config
        model = model or cfg.embed_model
        if not texts:
            return TokenCount(0, True, "empty_list", model)
        size = max(1, batch_size or cfg.embed_batch_size)
        key = (model, "many", hashlib.sha256("\x00".join(texts).encode("utf-8")).hexdigest())
        with self._lock:
            hit = self._cache.get(key)
            if hit and time.monotonic() - hit[0] < self.cache_ttl_s:
                c = hit[1]
                return TokenCount(c.tokens, c.available, c.method, c.model,
                                  c.reason, True, c.batches)
        total = 0
        batches = 0
        for i in range(0, len(texts), size):
            part = texts[i:i + size]
            n, err = self._try_embed_eval(part, model)
            if n is None:
                result = TokenCount(None, False, "unavailable", model,
                                    f"第 {batches + 1} 批 token 计数失败：{err}", batches=batches)
                with self._lock:
                    self._cache[key] = (time.monotonic(), result)
                return result
            total += n
            batches += 1
            if cfg.embed_gap_ms:
                time.sleep(cfg.embed_gap_ms / 1000.0)
        result = TokenCount(total, True,
                            "ollama./api/embed.prompt_eval_count", model,
                            batches=batches)
        with self._lock:
            self._cache[key] = (time.monotonic(), result)
        return result

    # ── 具体端点 ──────────────────────────────────────────────────────────
    def _try_tokenize(self, text: str, model: str) -> int | None:
        if self._tokenize_supported is False:
            return None
        import httpx

        try:
            with httpx.Client(trust_env=False, timeout=3.0) as c:
                r = c.post(self.provider.config.base_url + "/api/tokenize",
                           json={"model": model, "input": text})
            if r.status_code == 404:
                self._tokenize_supported = False
                return None
            if r.status_code != 200:
                return None
            self._tokenize_supported = True
            toks = r.json().get("tokens")
            return len(toks) if isinstance(toks, list) else None
        except Exception as exc:
            _log.debug("tokens.tokenize_failed cause=%s", exc)
            return None

    def _try_embed_eval(self, texts: list[str], model: str) -> tuple[int | None, str]:
        import httpx

        try:
            with httpx.Client(trust_env=False,
                              timeout=self.provider.config.embed_timeout_s) as c:
                r = c.post(self.provider.config.base_url + "/api/embed",
                           json={"model": model, "input": texts})
            if r.status_code != 200:
                return None, f"HTTP {r.status_code}"
            n = r.json().get("prompt_eval_count")
            return (int(n), "") if isinstance(n, (int, float)) else (None, "缺少 prompt_eval_count")
        except Exception as exc:
            return None, str(exc)

    def _try_generate_eval(self, text: str, model: str) -> int | None:
        """用真实 chat 模型跑 1 个 token，只为拿它自己的 prompt_eval_count。

        这不是估算：计数由模型 tokenizer 产生。``num_predict=1`` 把生成成本压到最低，
        结果进缓存，同一段提示词不会重复触发。
        """
        import httpx

        try:
            with httpx.Client(trust_env=False,
                              timeout=self.provider.config.llm_timeout_s) as c:
                r = c.post(
                    self.provider.config.base_url + "/api/generate",
                    json={"model": model, "prompt": text, "stream": False,
                          "options": {"num_predict": 1}},
                )
            if r.status_code != 200:
                return None
            n = r.json().get("prompt_eval_count")
            return int(n) if isinstance(n, (int, float)) else None
        except Exception as exc:
            _log.debug("tokens.generate_eval_failed cause=%s", exc)
            return None

    def safe_upper_bound(self, text: str, *, model: str | None = None) -> tuple[int, str]:
        """给需要「token 上界」的闸门用：拿不到真实计数时以字符数作保守上界。

        中文 1 字符 ≈ 1 token、英文 4 字符 ≈ 1 token，因此 len(text) 不会低估，
        只可能让闸门更保守地多跳过几对；绝不把上界伪装成实测值。
        """
        c = self.count(text, model=model, kind="chat")
        if c.available and c.tokens is not None:
            return c.tokens, c.method
        return len(text), "char_upper_bound(token_counter_unavailable)"


__all__ = ["TokenCount", "TokenCounter"]
