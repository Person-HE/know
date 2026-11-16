"""领域端口（Protocol）。业务码只依赖这些协议，不依赖具体实现。

为什么现在就立这四个协议：存储从 SQLite+sqlite-vec 换成别的向量库、
嵌入从本机 Ollama 换/并到远端 API，都是随时可能发生的动作（阶段 9 那一档本项目不做，
见 `../docs/py-refactor/08`，但换实现类这件事本身不因此消失）。
如果到那时才发现业务码里到处 `import sqlite3`，抽象成本会高到只能重写。
协议先行是这件事唯一的低成本做法。

对外怎么讲这条：「业务码只依赖协议，换实现类不动业务码」——这句现在就能成立，
因为有 `tests/test_sqlite_vec.py` 的端口一致性断言兜着。
**不要**说「换向量库后两套实现的评测指标差 ≤1 个百分点」：那需要两个实现各跑一遍评测，
现在只有一个实现，那个数字没人测过。没测过的数字不进对外口径。
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Protocol, runtime_checkable

from know_rag.domain.types import (
    AssistantTurn,
    ChatMessage,
    ChatResult,
    Hit,
    RetrievalResult,
    Source,
)


@runtime_checkable
class Embedder(Protocol):
    """文本 → 向量。实现必须保证返回已向 L2 归一化的向量。
    这条纪律的来历要按端点分开说（01 文档 2026-10-17 更正记录）：
    旧 `/api/embeddings` 端点下 bge-m3 实测 norm=26.62（未归一化），
    阶段 2 换到 Ollama 原生 `/api/embed` 后实测 norm≈1.0——**归一化是端点的性质，
    不是模型的性质**，而端点随时可能换（换模型、换部署、升级 Ollama 都会变）。
    所以实现里仍无条件归一化（幂等，已归一的向量再归一不变），
    不让调用方各写一遍，否则写入端与查询端迟早不对称。"""

    async def embed(self, texts: list[str]) -> list[list[float]]: ...

    def dim(self) -> int: ...


@runtime_checkable
class ChatModel(Protocol):
    async def complete(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float = 0.3,
        max_tokens: int | None = None,
    ) -> ChatResult: ...

    def stream(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float = 0.3,
    ) -> AsyncIterator[str]:
        """阶段 8 补。现在先立签名，是为了让「有没有流式」成为接口层的显式缺口，
        而不是某天临时给某个函数加个参数。TS 版这里什么都没有——`ILlmProvider` 只有
        `complete`，全库 grep `text/event-stream` 零命中。

        注意这里是 `def` 不是 `async def`：异步生成器函数（体内有 yield 的
        async def）被调用时**直接返回** AsyncIterator，不返回协程——协议写成
        `async def ... -> AsyncIterator` 会要求实现返回「协程的协程」，永远对不上
        （mypy 实测把 OllamaChatModel 判不兼容）。结构化类型的坑，立此存照。"""
        ...


@runtime_checkable
class VectorStore(Protocol):
    """向量存储端口。SQLite 与 Postgres 各一个实现。

    写入端只吃 `Hit` + 向量：Hit 已经带着 chunk_id/doc_id/kb_id，
    这些就是 vec0 的元数据列，不需要再造一个 `VectorRecord` 中间结构。

    `knn` 的 `source` 参数决定查哪张表（文档块 / 个人记忆），
    两条路的分数口径必须一致（都是 `1 - d²/2`），否则阶段 6 的双路加权就没法比。
    """

    def declared_dim(self) -> int | None: ...

    def upsert(self, hits: list[Hit], vectors: list[list[float]]) -> int: ...

    def knn(
        self, query_vector: list[float], kb_id: int, k: int, *, source: Source = "vec_chunks"
    ) -> list[Hit]: ...

    def delete_by_doc(self, doc_id: str) -> int: ...


@runtime_checkable
class Reranker(Protocol):
    """阶段 5。两段检索的第二段：对 (query, candidate) 逐对打分，返回按分降序的命中。

    参数名与 retrieval/rerank.py 的实现口一致（hits/k）——协议与实现各写一套
    参数名，结构化类型照样能过，但读代码的人要靠脑内改名器对齐，不值当。"""

    async def rerank(self, query: str, hits: list[Hit], k: int) -> list[Hit]: ...


@runtime_checkable
class ToolCallingChat(Protocol):
    """带工具调用的一次对话（卡 20 的入口）。

    为什么不并进 ChatModel：工具调用是**能力**不是所有对话都需要的。
    ChatModel 保持 messages→content 的最小面；harness 只依赖本协议，
    将来换 provider 时按能力分开实现。TS 版 ILlmProvider 没有这一层——
    全库 grep `tool_call` 零命中，这就是「调一次 API」和「有 agent」的分界。"""

    async def complete_with_tools(
        self,
        messages: list[ChatMessage],
        *,
        tools: list[dict[str, object]],
        temperature: float = 0.0,
    ) -> AssistantTurn: ...
