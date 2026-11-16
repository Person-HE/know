"""精排层测试（阶段 5）。

交叉编码器真模型的前向不在单测里跑（要下模型+进显存），它的正确性由
sweep 实验真实验证；单测钉住的是**编排与解析**这两件纯逻辑的事：
LLM 分数解析的容错、两段检索的池深与截断、同分确定性。
"""

from __future__ import annotations

import pytest

from know_rag.domain.types import ChatMessage, ChatResult, Hit, TokenUsage
from know_rag.retrieval.rerank import LlmReranker, TwoStageRetriever


def _hit(cid: str, score: float = 0.0) -> Hit:
    return Hit(chunk_id=cid, doc_id="d1", kb_id=1, text=f"文本{cid}",
               score=score, source="rrf_fused")


class FakeChat:
    """按预设脚本回话；顺带记录收到的 prompt 供断言。"""

    def __init__(self, replies: list[str]) -> None:
        self._replies = list(replies)
        self.prompts: list[str] = []

    async def complete(
        self, messages: list[ChatMessage], *, temperature: float = 0.3,
        max_tokens: int | None = None,
    ) -> ChatResult:
        self.prompts.append(messages[0].content)
        return ChatResult(content=self._replies.pop(0), usage=TokenUsage(0, 0, 0))


class FakeBase:
    """记录每次的取数深度，返回固定池。"""

    def __init__(self, pool: list[Hit]) -> None:
        self._pool = pool
        self.depths: list[int] = []

    async def search(self, query: str, kb_id: int, k: int) -> list[Hit]:
        self.depths.append(k)
        return self._pool[:k]


class IdentityReranker:
    """按原序截断，只把 source 换成 rerank——验证 TwoStage 的编排职责。"""

    def __init__(self) -> None:
        self.saw_k: list[int] = []

    async def rerank(self, query: str, hits: list[Hit], k: int) -> list[Hit]:
        self.saw_k.append(k)
        return [
            Hit(chunk_id=h.chunk_id, doc_id=h.doc_id, kb_id=h.kb_id, text=h.text,
                score=1.0, source="rerank")
            for h in hits[:k]
        ]


# ── LlmReranker：解析与容错 ──────────────────────────────────────────


async def test_llm_rerank_orders_by_score() -> None:
    chat = FakeChat(["[8, 0, 3]"])
    hits = [_hit("a"), _hit("b"), _hit("c")]
    got = await LlmReranker(chat=chat).rerank("q", hits, 2)
    assert [h.chunk_id for h in got] == ["a", "c"]  # 8 > 3 > 0，截 2
    assert got[0].score == 0.8  # 0-10 折算 (0,1)，与交叉编码器同口径
    assert got[0].source == "rerank"


async def test_llm_rerank_unparsable_sinks_to_bottom() -> None:
    # 坏输出宁可沉底也不给中间分——解析缺项是 -1.0，不猜
    chat = FakeChat(["我看不懂这个任务"])
    hits = [_hit("a"), _hit("b")]
    got = await LlmReranker(chat=chat).rerank("q", hits, 2)
    assert [h.chunk_id for h in got] == ["a", "b"]  # 同分(-1)按 chunk_id 破平，原序保持
    assert got[0].score == pytest.approx(-0.1)


async def test_llm_rerank_batches_long_pool() -> None:
    # 池 45、批 20 → 3 次调用，不是 45 次（逐条调用 = 延迟线性爆炸，03 手册原话）
    chat = FakeChat([f"[{i % 11}, 1]" for i in range(3)])
    hits = [_hit(f"c{i:02d}") for i in range(45)]
    got = await LlmReranker(chat=chat, batch_size=20).rerank("q", hits, 10)
    assert len(chat.prompts) == 3
    assert len(got) == 10


async def test_llm_rerank_extra_numbers_truncated() -> None:
    # 模型话痨多报了分数：只取与候选等长的前缀
    chat = FakeChat(["[5, 9, 7, 1, 2, 3]"])
    hits = [_hit("a"), _hit("b")]
    got = await LlmReranker(chat=chat).rerank("q", hits, 2)
    assert [h.chunk_id for h in got] == ["b", "a"]  # 9 > 5，多余元素被丢弃


async def test_llm_rerank_empty_inputs() -> None:
    chat = FakeChat([])
    assert await LlmReranker(chat=chat).rerank("q", [], 5) == []
    hits = [_hit("a")]
    assert await LlmReranker(chat=chat).rerank("q", hits, 0) == []
    assert chat.prompts == []  # 没必要的调用一次都不发


# ── TwoStageRetriever：池深与截断 ────────────────────────────────────


async def test_two_stage_fetches_full_pool_even_for_small_k() -> None:
    pool = [_hit(f"p{i}") for i in range(50)]
    base = FakeBase(pool)
    rr = IdentityReranker()
    got = await TwoStageRetriever(base=base, reranker=rr, top_k1=50).search("q", 1, 10)
    assert base.depths == [50]  # 池深=max(k, top_k1)：k=10 也取满 50
    assert rr.saw_k == [10]
    assert len(got) == 10
    assert all(h.source == "rerank" for h in got)


async def test_two_stage_k_larger_than_pool_depth() -> None:
    pool = [_hit(f"p{i}") for i in range(5)]
    base = FakeBase(pool)
    got = await TwoStageRetriever(base=base, reranker=IdentityReranker(),
                                  top_k1=50).search("q", 1, 10)
    assert base.depths == [50]  # 取数深度 = max(k, top_k1)，池浅就让第一段自然返回少
    assert len(got) == 5  # 精排只能重排已有的，凭空变不出第 6 条
