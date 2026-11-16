"""Ollama 嵌入客户端（bge-m3）。

阶段 2 的完整实现：批量取向量 + L2 归一化 + 并发限流 + 只重试该重试的错。

三个决定，每一个都有实测依据：

1. **用 /api/embed 而不是 /api/embeddings**。实测（Ollama 0.13.5，本机）：
   - `/api/embeddings {"model","prompt"}` 单条，返回模长 **26.621098**；
   - `/api/embed {"model","input":[...]}` 批量，返回模长 **1.000000**。
   同一模型同一文本，两个端点的模长差 26 倍。批量端点还少 31 次 HTTP 往返。
   但**不因为新端点已归一化就跳过 normalize**：见下条。

2. **归一化无条件做**（`embed_force_l2_normalize` 为真时）。
   `cos = 1 - d²/2` 的前提是单位向量，而这个前提由谁保证是易碎的：换端点、换模型、
   换成远端 OpenAI 兼容嵌入服务，任何一次都会改变「服务端给的是不是单位向量」。
   归一化对单位向量幂等，所以无条件做唯一的安全成本是多一次除法。
   正确性层在 `embedding/normalize.py`，写入端与查询端都走这一个实现，不对称就不可能出现。

3. **限并发而不是限批量大小**是主要旋钮。实测 3 条一批 0.62s，说明瓶颈在服务端排队；
   本机同时还有 chat 模型要显存（4060 8G，Ollama 会进 low vram mode）。
   `embed_concurrency` 默认 4，`embed_batch_size` 默认 32。

失败语义（`errors.py` 顶部的纪律）：这里**只如实抛出** AIF005（服务不可用）、
AIF006（维度不符）、AIF007（条数不符），
是否降级由调用方决定——问答链路降级为无检索直答，索引/重建链路必须显式失败。
"""

from __future__ import annotations

import asyncio
import math
import time
from typing import Any, cast

import httpx
import structlog

from know_rag.config import Settings, get_settings
from know_rag.domain.ports import Embedder
from know_rag.embedding.normalize import normalize_batch
from know_rag.errors import ErrorCode, ExternalFailureError
from know_rag.gpu.budget import keep_alive_payload

log = structlog.get_logger("embedding")


class _Retryable(Exception):
    """内部信号：只有超时/429/5xx 走这条，4xx 语义错误直接 raise_for_status。"""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class OllamaEmbedder(Embedder):
    def __init__(
        self, settings: Settings | None = None, client: httpx.AsyncClient | None = None
    ) -> None:
        self._s = settings or get_settings()
        self._client = client
        # 信号量在第一次使用时建：asyncio 的原语绑 event loop，
        # 在 __init__（可能不在 loop 里）建会在 pytest-asyncio 换 loop 时炸。
        self._sem: asyncio.Semaphore | None = None

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                base_url=self._s.ollama_base_url,
                timeout=httpx.Timeout(self._s.embed_timeout_ms / 1000.0),
            )
        return self._client

    async def _get_sem(self) -> asyncio.Semaphore:
        if self._sem is None:
            self._sem = asyncio.Semaphore(self._s.embed_concurrency_eff)
        return self._sem

    async def embed(self, texts: list[str]) -> list[list[float]]:
        """一批文本 → 一批单位向量，顺序严格对齐。

        空列表当错误处理：上层「没有待嵌的块」应该是分支，不是发一个空请求。
        真正的长列表由 `embed_all` 切批并发；这里保持「一次调用 = 一次 HTTP」的语义，
        单条查询（问答链路）走这条路时不会被切批逻辑绕进去。
        """
        if not texts:
            raise ValueError("embed: texts 不能为空（空批量应当由上层拦掉，不是发一个空请求）")
        # _embed_batch 内部已经按配置归一化过，这里不再重复做——
        # 归一化点只留一处，才不会出现「这条路径归一化了、那条没有」。
        return await self._embed_batch(texts)

    async def embed_all(self, texts: list[str]) -> list[list[float] | None]:
        """切批 + 限并发 + 保序，返回**每条文本一个位置**的列表，失败批次的槽位是 None。

        为什么返回 None 而不是直接抛：全量嵌入是一次十几分钟的操作，
        第 200 批失败不该把前 199 批的计算丢掉。调用方（`know-rag embed`）把非 None 的部分
        立刻落库、按 None 报失败数并重跑——重跑时增量判据会只补那些没入库的块。
        问答链路的单次查询不用这个方法，它用 `embed()`：那条路要的是「要么给向量要么抛错」。

        保序靠 `gather` 的返回顺序等于提交顺序，不靠锁也不靠 append——
        这样 None 的位置才和输入文本的位置严格对得上，落库时不会把向量配错块。
        """
        if not texts:
            raise ValueError("embed_all: texts 不能为空")
        size = self._s.embed_batch_size
        batches = [texts[i : i + size] for i in range(0, len(texts), size)]
        t0 = time.perf_counter()
        results = await asyncio.gather(
            *(self._embed_one_batch(b) for b in batches), return_exceptions=True
        )
        out: list[list[float] | None] = []
        failed_batches: list[int] = []
        for i, r in enumerate(results):
            if isinstance(r, BaseException):
                failed_batches.append(i)
                # 只报「第几批失败」不够定位——第一次全量实测里，异常类型才是破案线索。
                # 把前几批的异常类型与消息打出来，重复失败一眼能看出是超时还是代码 bug。
                if len(failed_batches) <= 3:
                    log.error(
                        "embedding.batch_exception",
                        batch=i,
                        cause=type(r).__name__,
                        message=str(r)[:300],
                    )
                out.extend([None] * len(batches[i]))
            else:
                out.extend(list(r))
        elapsed = time.perf_counter() - t0
        log.info(
            "embedding.batch_done",
            texts=len(texts),
            batches=len(batches),
            failed_batches=len(failed_batches),
            concurrency=self._s.embed_concurrency,
            elapsed_s=round(elapsed, 1),
            per_text_ms=round(elapsed * 1000 / max(1, len(texts)), 1),
        )
        if failed_batches:
            log.error(
                "embedding.incomplete",
                failed_batches=failed_batches[:10],
                total_batches=len(batches),
                hint="重跑 know-rag embed：增量判据只会补没入库的那些块",
            )
        return out

    async def _embed_one_batch(self, texts: list[str]) -> list[list[float]]:
        async with await self._get_sem():
            vecs = await self._embed_batch(texts)
            # 低显存档的让口：持锁期间歇一下，等于给 Ollama 队列让出一个时间片，
            # 别人（chat 请求、同机其他任务）能插进来。full 档 gap=0，行为不变。
            gap_ms = self._s.embed_gap_ms_eff
            if gap_ms > 0:
                await asyncio.sleep(gap_ms / 1000.0)
            return vecs

    async def _embed_batch(self, texts: list[str]) -> list[list[float]]:
        raw = await self._post_with_retry(
            "/api/embed",
            {"model": self._s.embed_model, "input": texts, **keep_alive_payload(self._s)},
        )
        vecs = cast(list[list[float]], raw.get("embeddings") or [])
        if len(vecs) != len(texts):
            # 数量不匹配是「部分成功」，比整体失败更危险：它会安静地错位，
            # 于是第 i 块的向量其实是第 i+1 块的。当场拒，不猜。
            raise ExternalFailureError(
                ErrorCode.AIF007,
                "嵌入返回的向量条数与请求文本条数不一致",
                {"got": len(vecs), "expected": len(texts), "model": self._s.embed_model},
            )
        self._check_dim(vecs, index=None)
        if self._s.embed_force_l2_normalize:
            return normalize_batch(vecs)
        return vecs

    def _check_dim(self, vecs: list[list[float]], *, index: int | None) -> None:
        for i, v in enumerate(vecs):
            if len(v) != self._s.embed_dim:
                raise ExternalFailureError(
                    ErrorCode.AIF006,
                    "嵌入维度与配置不一致，向量表需重建",
                    {
                        "got": len(v),
                        "expected": self._s.embed_dim,
                        "model": self._s.embed_model,
                        "index": i if index is None else index,
                    },
                )

    async def _post_with_retry(self, path: str, payload: dict[str, Any]) -> dict[str, Any]:
        client = await self._get_client()
        last = "unknown"
        for attempt in range(1, self._s.embed_max_retries + 1):
            try:
                resp = await client.post(path, json=payload)
                if resp.status_code == 429 or resp.status_code >= 500:
                    raise _Retryable(f"http_{resp.status_code}")
                resp.raise_for_status()
                return cast(dict[str, Any], resp.json())
            except (_Retryable, httpx.TimeoutException, httpx.TransportError) as exc:
                last = getattr(exc, "reason", None) or type(exc).__name__
                if attempt >= self._s.embed_max_retries:
                    break
                delay = min(2.0 ** (attempt - 1), 8.0)
                log.warn(
                    "embedding.retry",
                    attempt=attempt,
                    delay_s=delay,
                    cause=last,
                    model=self._s.embed_model,
                    batch=len(payload.get("input") or []),
                )
                await asyncio.sleep(delay)
        raise ExternalFailureError(
            ErrorCode.AIF005,
            "嵌入服务不可用",
            {"model": self._s.embed_model, "attempts": self._s.embed_max_retries, "cause": last},
        )

    def dim(self) -> int:
        return self._s.embed_dim

    @staticmethod
    def norms(vecs: list[list[float]]) -> list[float]:
        """诊断用：一批向量的模长。gate 1 的「归一化后 norm==1」在 CLI 里靠它打印实测值。"""
        return [round(math.sqrt(sum(x * x for x in v)), 6) for v in vecs]
