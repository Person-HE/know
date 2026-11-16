"""精排：两段检索的第二段（阶段 5）。

第一段（阶段 2/4）负责「别漏」——召回深度 50 的候选池；这一段负责「排准」——
用比余弦/RRF 更懂语义的打分器把池子里真正相关的顶上去，同时产出
**可与拒答阈值比较的分数**（阶段 4 hybrid.py 留下的欠账：RRF 分不可比，
拒答判定一直欠着一个统一口径，就是这里的精排分）。

两个实现，一个接口（rerank(query, hits, k) -> list[Hit]）：

- CrossEncoderReranker：FlagReranker（bge-reranker-v2-m3）。交叉编码器把
  query+doc 拼一起过一遍模型，每条候选一次前向——所以必须**批量**算，
  逐条调用会把延迟做成线性爆炸（03 手册阶段 5 的坑原话）。
- LlmReranker：降级档。torch/GPU 不可用时用 chat 模型一次打完整个候选批，
  精度与稳定性都差一档，但链路不断——降级也是被设计出来的行为，不是事故。

常驻/释放纪律：模型加载一次常驻进程（加载要下模型+进显存，按次加载是灾难）；
unload() 提供显式释放，给「reranker 与 chat 模型错峰」用（4060 8G 的现实）。
"""

from __future__ import annotations

import asyncio
import re
from typing import Protocol

from know_rag.domain.types import ChatMessage, ChatResult, Hit
from know_rag.prompts import registry

DEFAULT_RERANK_MODEL = "BAAI/bge-reranker-v2-m3"
# 每批送进 compute_score 的 pair 数。bge-reranker-v2-m3 fp16 单 pair 序列
# (query+doc) 约 1k token，32 一批峰值显存 <2GB，4060 8G 与 chat 模型共存有余量。
DEFAULT_BATCH_SIZE = 32


class Reranker(Protocol):
    """与 HybridRetriever 同风格的精排接口；实现方负责排序与截断。"""

    async def rerank(self, query: str, hits: list[Hit], k: int) -> list[Hit]: ...


class BaseRetriever(Protocol):
    """第一段检索的最小形态（与 eval.runner.Retriever 协议同形，职责分层不互相 import）。"""

    async def search(self, query: str, kb_id: int, k: int) -> list[Hit]: ...


class ChatModelPort(Protocol):
    """LlmReranker 对 chat 模型的最小依赖面（鸭子注入，不为 sweep 拉起整条依赖链）。"""

    async def complete(
        self, messages: list[ChatMessage], *, temperature: float = 0.3,
        max_tokens: int | None = None,
    ) -> ChatResult: ...


class CrossEncoderReranker:
    """FlagReranker 封装。CPU 密集（含 CUDA 同步），整体丢 asyncio.to_thread，
    不占事件循环（卡 1 的教训：阻塞事件循环等于把并发检索退化成串行）。"""

    def __init__(
        self,
        *,
        model_name: str = DEFAULT_RERANK_MODEL,
        batch_size: int = DEFAULT_BATCH_SIZE,
        use_fp16: bool = True,
        release_after_call: bool = False,
    ) -> None:
        self._model_name = model_name
        self._batch_size = batch_size
        self._use_fp16 = use_fp16
        # 低显存档：每次排完就 unload，把显存还给系统（下一次调用重载，代价是一条查询
        # 多几秒加载）。默认 False——常驻是有意的默认行为，让口是按机器情况打开的。
        self._release_after_call = release_after_call
        self._model: object | None = None
        self._load_lock = asyncio.Lock()

    @classmethod
    def from_settings(cls, settings: Settings) -> CrossEncoderReranker:
        """唯一的「配置 → 精排器」入口：档位覆盖在这里落地，调用点不再各拼各的。"""
        return cls(
            model_name=settings.rerank_model,
            batch_size=settings.rerank_batch_size_eff,
            use_fp16=settings.rerank_use_fp16,
            release_after_call=settings.rerank_release_after_call_eff,
        )

    def _load_sync(self) -> object:
        # 延迟导入：torch/FlagEmbedding 只在这一处被碰，缺依赖时报错有明确指向。
        import torch
        from FlagEmbedding import FlagReranker

        device = "cuda" if torch.cuda.is_available() else "cpu"
        return FlagReranker(
            self._model_name, use_fp16=self._use_fp16 and device == "cuda", device=device
        )

    async def _ensure_loaded(self) -> object:
        if self._model is None:
            async with self._load_lock:  # 并发首调只加载一次
                if self._model is None:
                    self._model = await asyncio.to_thread(self._load_sync)
        return self._model

    async def rerank(self, query: str, hits: list[Hit], k: int) -> list[Hit]:
        if not hits or k <= 0:
            return []
        # 让口档必须串行：并发时 A 排完 unload、B 正拿着同一个模型打分，
        # 那是「释放正在被使用的对象」——不是慢，是报错。锁只在这条分支加，
        # 常驻档（默认）不引入新的串行点。
        if self._release_after_call:
            async with self._call_lock:
                return await self._rerank_once(query, hits, k, release=True)
        return await self._rerank_once(query, hits, k, release=False)

    async def _rerank_once(self, query: str, hits: list[Hit], k: int,
                           *, release: bool) -> list[Hit]:
        model = await self._ensure_loaded()

        def score_all() -> list[float]:
            pairs = [[query, h.text] for h in hits]
            # normalize=True：logit 过 sigmoid 折到 (0,1)，才有资格与阈值比较。
            scores = model.compute_score(pairs, normalize=True, batch_size=self._batch_size)  # type: ignore[attr-defined]
            # 单候选时 FlagReranker 返回标量而不是列表——口径统一成列表
            return scores if isinstance(scores, list) else [float(scores)]

        try:
            scores = await asyncio.to_thread(score_all)
        finally:
            # 报错也要还卡：让口档的意义就是「不管这单成没成，显存不留在我这儿」
            if release:
                await self.unload()
        if len(scores) != len(hits):  # 防御：库行为变了宁可报错不静默错排
            raise RuntimeError(f"精排分数 {len(scores)} 条 ≠ 候选 {len(hits)} 条")
        ranked = sorted(
            zip(scores, hits, strict=True), key=lambda p: (-p[0], p[1].chunk_id)
        )
        return [
            Hit(
                chunk_id=h.chunk_id, doc_id=h.doc_id, kb_id=h.kb_id, text=h.text,
                score=float(s), source="rerank",
            )
            for s, h in ranked[:k]
        ]

    async def unload(self) -> None:
        """显式释放显存。cudaEmptyCache 不做的话显存只还给 PyTorch 不还给系统。"""
        if self._model is None:
            return
        self._model = None  # 先丢引用（引用计数回收模型），再向系统讨回显存
        await asyncio.to_thread(_release_cuda_cache)


def _release_cuda_cache() -> None:
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except ImportError:
        pass


_NUM = re.compile(r"\d+(?:\.\d+)?")


class LlmReranker:
    """LLM 重排降级档：一次调用给整个候选批打分（0-10），不是逐条调——
    逐条调用 50 候选 = 50 次 LLM 往返，延迟线性爆炸与交叉编码器同病。"""

    def __init__(self, *, chat: ChatModelPort, batch_size: int = 20) -> None:
        self._chat = chat
        self._batch = batch_size

    @staticmethod
    def _prompt(query: str, texts: list[str]) -> str:
        # 提示词本体在 prompts/templates/rerank_llm_v1.md（阶段 7 卡 17 迁库）。
        # 这里只留「编号候选拼装」——那是数据整形不是提示词；400 字截断是候选池口径，
        # 挪进模板反而会让扫描测试误报「业务码内嵌提示词」。
        numbered = "\n".join(f"[{i}] {t[:400]}" for i, t in enumerate(texts))
        return registry.get("rerank_llm").render_user(query=query, numbered=numbered)

    async def rerank(self, query: str, hits: list[Hit], k: int) -> list[Hit]:
        if not hits or k <= 0:
            return []
        scores = [-1.0] * len(hits)
        for start in range(0, len(hits), self._batch):
            chunk = hits[start : start + self._batch]
            texts = [h.text for h in chunk]
            res = await self._chat.complete(
                [ChatMessage(role="user", content=self._prompt(query, texts))],
                temperature=0.0,
            )
            found = [float(x) for x in _NUM.findall(res.content)][: len(chunk)]
            # 解析缺项保持 -1.0（沉底），不猜——坏输出宁可降权也不给中间分
            scores[start : start + len(found)] = found
        ranked = sorted(
            zip(scores, hits, strict=True), key=lambda p: (-p[0], p[1].chunk_id)
        )
        return [
            Hit(
                chunk_id=h.chunk_id, doc_id=h.doc_id, kb_id=h.kb_id, text=h.text,
                score=float(s) / 10.0, source="rerank",  # 0-10 折算 (0,1) 与交叉编码器同口径
            )
            for s, h in ranked[:k]
        ]


class TwoStageRetriever:
    """两段检索编排：第一段取候选池 → 精排 → 截 k。

    对 runner.Retriever 协议同形。第一段的取数深度 = max(k, top_k1)：
    精排只能在「已召回」的池子里重排，池子比 k 浅就没有重排的余地。
    """

    def __init__(self, *, base: BaseRetriever, reranker: Reranker, top_k1: int = 50) -> None:
        self._base = base
        self._reranker = reranker
        self._k1 = top_k1

    async def search(self, query: str, kb_id: int, k: int) -> list[Hit]:
        pool = await self._base.search(query, kb_id, max(k, self._k1))
        return await self._reranker.rerank(query, pool, k)
