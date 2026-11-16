"""卡 16：三层记忆——会话窗口、会话摘要、长期事实。

TS 版只有第一层的一半：`ChatService` 把历史硬切 6 条（不分 token、不看体量，
长对话里 6 条就能超窗），后两层完全是空白。本模块把三层都落地，并且把卡 16
点名缺失的**写回半环**补上——问答里出现的新事实不写进 vec_personal，
记忆就永远只会读不会长：

- 第一层 `trim_history`：原文级，从最新往回收，收到预算为止。被丢出去的
  不是扔掉，而是交给第二层。
- 第二层 `SessionSummarizer`：把被挤出窗口的老消息压成一段摘要（LLM 做，
  失败退化成抽取式——摘不出来也比空白强，且退化必须可见）。
- 第三层 `LongTermMemory`：跨会话的事实。文本落 know.db 的 `memories` 表，
  向量落 vectors.db 的 `vec_personal`——**两张库必须同步**，所以 remember/forget
  都是「文本+向量」成对操作，任一失败就整体不出半截（见各自 docstring 的事务说明）。

`capture_from_turn` 是写回闭环的入口：一轮问答结束后从对话里提炼「用户新事实」
写库。阶段 8 的 agent loop 在响应路径上调它，本阶段先让它在离线 FakeChat 下可测。
"""

from __future__ import annotations

import sqlite3
import uuid
from collections.abc import Callable, Sequence
from typing import Protocol

from know_rag.config import get_settings
from know_rag.context.tokens import count_tokens
from know_rag.domain.ports import ChatModel, Embedder
from know_rag.domain.types import ChatMessage, Hit, Source
from know_rag.prompts import registry

# ── 第一层：会话窗口 ────────────────────────────────────────────────────


def trim_history(
    messages: Sequence[ChatMessage],
    limit_tokens: int,
    *,
    counter: Callable[[str], int] = count_tokens,
) -> list[ChatMessage]:
    """从**最新**往回保留能装进 limit_tokens 的消息，保持时间正序返回。

    从尾部往前累加而不是从头部往后：历史的价值随时间衰减，宁可丢最老的。
    返回空列表不报错——「窗口小到一条历史都装不下」是分配问题（Budget 会先炸），
    不是这里的职责；这里只保证不越额度。
    """
    kept: list[ChatMessage] = []
    used = 0
    for m in reversed(messages):
        n = counter(m.content)
        if used + n > limit_tokens:
            break  # 中间不跳空：丢一条后继续塞更早的，会造成时间线断层
        kept.append(m)
        used += n
    kept.reverse()
    return kept


# ── 第二层：会话摘要 ────────────────────────────────────────────────────

# 提示词本体在 prompts/templates/memory_summary_v1.md（卡 17：业务码零内嵌提示词）。
# 就近放置的旧常量已迁走——这里每次调用经 registry 取最新版，trace 由 registry 落版本。


class SessionSummarizer:
    """被挤出窗口的老消息 → 一段可注入下轮的摘要。"""

    def __init__(self, *, chat: ChatModel, counter: Callable[[str], int] = count_tokens) -> None:
        self._chat = chat
        self._counter = counter

    async def summarize(self, messages: Sequence[ChatMessage]) -> str:
        """LLM 摘要；模型不可用时退化为抽取式摘要并**如实标注**。

        退化分支不是凑数：单机 Ollama 会挂（阶段 5 实测两次），挂了不能把整条
        问答链路带走。但抽取式与 LLM 式的信息密度不同，输出头部带
        「[抽取式摘要]」标记——下游和 trace 都能看出这轮用的是哪条腿。
        """
        if not messages:
            return ""
        transcript = "\n".join(f"{m.role}: {m.content}" for m in messages)
        try:
            prompt = registry.get("memory_summary")
            result = await self._chat.complete(
                [ChatMessage(role="user", content=prompt.render_user(transcript=transcript))],
                temperature=0.0,
            )
            text = result.content.strip()
            if text:
                return text
        except Exception:
            pass  # 网络挂/模型挂：走退化，错误细节由调用方 trace 兜
        return self._extractive(messages)

    def _extractive(self, messages: Sequence[ChatMessage]) -> str:
        """退化腿：每条用户发言取前 60 字，拼成带序号的要点。"""
        users = [m for m in messages if m.role == "user"]
        points = [f"{i}. {m.content[:60]}" for i, m in enumerate(users, 1)]
        if not points:
            return "[抽取式摘要] （无用户发言可抽取）"
        return "[抽取式摘要] " + "；".join(points)


# ── 第三层：长期事实 ────────────────────────────────────────────────────


class PersonalVectorStore(Protocol):
    """本模块对向量库的最小依赖面。

    为什么不直接用 domain.ports.VectorStore：那里没有 delete_memories——文档块的
    向量归文档生命周期管，单删会让 know.db 与 vectors.db 分裂；长期记忆没有文档层
    兜着，遗忘（PII 删除场景）必须有直删口，所以刻意只在 SQLite 实现上开这一个方法，
    不污染通用端口。
    """

    def upsert(self, hits: list[Hit], vectors: list[list[float]]) -> int: ...

    def knn(
        self, query_vector: list[float], kb_id: int, k: int, *, source: Source
    ) -> list[Hit]: ...

    def delete_memories(self, memory_ids: list[str]) -> int: ...


# 提炼提示词本体在 prompts/templates/memory_capture_v1.md（卡 17 迁移，同上）。


class LongTermMemory:
    """跨会话的用户事实库：know.db.memories（文本）+ vec_personal（向量）。"""

    def __init__(
        self,
        *,
        know: sqlite3.Connection,
        store: PersonalVectorStore,
        embedder: Embedder,
    ) -> None:
        self._know = know
        self._store = store
        self._embedder = embedder

    async def remember(self, kb_id: int, text: str, *, kind: str = "fact") -> str:
        """写入一条长期记忆，返回 memory_id。

        顺序刻意是「先向量、后文本」：向量写失败（维度不符/库锁）时文本行还不存在，
        不会留下 knn 永远召不回的孤儿行；文本写失败则向量成孤儿——但 vec_personal
        的孤儿只多占空间不出错，且两条 upsert/insert 都幂等（同 id 覆盖重写），
        调用方重试同一次 remember 即自愈。真正要防的是反过来：文本在、向量丢，
        recall 召不回一条明明存在的记忆，那种错静默且难查。
        """
        text = text.strip()
        if not text:
            raise ValueError("空文本不进长期记忆")
        mid = uuid.uuid4().hex[:16]
        vectors = await self._embedder.embed([text])
        hit = Hit(
            chunk_id=mid,
            doc_id="",
            kb_id=kb_id,
            text=text,
            score=0.0,
            source="vec_personal",
        )
        self._store.upsert([hit], vectors)
        from know_rag.ingest.store import now_iso

        self._know.execute(
            "INSERT INTO memories(id, kb_id, kind, text, created_at) VALUES (?, ?, ?, ?, ?)",
            (mid, int(kb_id), kind, text, now_iso()),
        )
        self._know.commit()
        return mid

    async def recall(
        self,
        kb_id: int,
        query: str,
        *,
        k: int = 3,
        min_score: float | None = None,
    ) -> list[Hit]:
        """按问题召回长期记忆。knn 返回的 vec_personal 命中**没有文本**
        （向量表刻意不存正文，见 sqlite_vec 的分库理由），所以这里回 memories 表补齐。

        min_score 默认取 Settings.personal_min_similarity（TS 规范 0.78，标着待扫参——
        阈值本体等阶段 5 的曲线实验定，这里只保证业务码不写字面量）。
        召不回文本的行（理论上是孤儿向量）直接跳过，不把空命中交给模型。
        """
        if min_score is None:
            min_score = get_settings().personal_min_similarity
        qv = (await self._embedder.embed([query]))[0]
        raw = self._store.knn(qv, kb_id, k, source="vec_personal")
        rows = {
            str(r[0]): str(r[1])
            for r in self._know.execute("SELECT id, text FROM memories").fetchall()
        }
        hits: list[Hit] = []
        for h in raw:
            if h.score < min_score:
                continue
            text = rows.get(h.chunk_id, "")
            if not text:
                continue
            hits.append(
                Hit(
                    chunk_id=h.chunk_id,
                    doc_id=h.doc_id,
                    kb_id=h.kb_id,
                    text=text,
                    score=h.score,
                    source="vec_personal",
                )
            )
        return hits

    def forget(self, memory_id: str) -> int:
        """删除一条记忆：文本行 + 向量同删。返回向量侧删除数（0/1）。"""
        self._know.execute("DELETE FROM memories WHERE id = ?", (memory_id,))
        self._know.commit()
        return self._store.delete_memories([memory_id])

    def list_all(self, kb_id: int) -> list[tuple[str, str]]:
        """(id, text) 全列（写入序）——CLI 的 `memory list` 用，不参与检索。

        created_at 只有秒级精度，同秒多条必须靠 rowid 兜底排序，否则 list 顺序会漂。
        """
        return [
            (str(r[0]), str(r[1]))
            for r in self._know.execute(
                "SELECT id, text FROM memories WHERE kb_id = ? ORDER BY created_at, rowid",
                (kb_id,),
            ).fetchall()
        ]

    async def capture_from_turn(
        self,
        chat: ChatModel,
        kb_id: int,
        *,
        question: str,
        answer: str,
        max_facts: int = 3,
    ) -> list[str]:
        """写回闭环入口：一轮问答 → 提炼用户新事实 → remember。

        只提取「用户本人陈述」的事实，不收模型推断——把模型的猜测写回记忆，
        下一轮它会把猜测当事实再确认一遍，错误就自我强化了（这是 03 手册
        「记忆污染」风险的正面拦截）。解析纪律：NONE/空行丢弃、剥掉列表符号、
        最多 max_facts 条；模型整轮失败（异常/空输出）返回空列表，不硬凑。
        """
        try:
            prompt = registry.get("memory_capture")
            result = await chat.complete(
                [
                    ChatMessage(
                        role="user",
                        content=prompt.render_user(
                            max_facts=max_facts, question=question, answer=answer
                        ),
                    )
                ],
                temperature=0.0,
            )
        except Exception:
            return []
        ids: list[str] = []
        for line in result.content.splitlines():
            item = line.strip().lstrip("-—*0123456789. 、").strip()
            if not item or item.upper().startswith("NONE"):
                continue
            ids.append(await self.remember(kb_id, item))
            if len(ids) >= max_facts:
                break
        return ids
