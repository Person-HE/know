"""卡 16：三层记忆。

第一、二层用 FakeChat 离线测；第三层走**真 SQLite**（know.db + vectors.db 各一），
因为这张卡的风险恰恰在两库同步——纯 Fake 测不出「文本写了向量没写」的半截态。
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from know_rag.context import memory as mem
from know_rag.domain.types import ChatMessage, ChatResult, TokenUsage
from know_rag.ingest import store as know_store
from know_rag.store import sqlite_vec as sv

DIM = 4
_NEAR = [1.0, 0.0, 0.0, 0.0]
_FAR = [0.0, 1.0, 0.0, 0.0]


class FakeEmbedder:
    """按文本查表给向量；表里没有的都用 _NEAR——同向距离 0、cos 1。

    查询文本命中 _FAR_KEYS 时给正交向量：L2² = 2 → cos = 0，专供阈值过滤测试。
    """

    _FAR_KEYS = ("无关",)

    def dim(self) -> int:
        return DIM

    async def embed(self, texts: list[str]) -> list[list[float]]:
        return [list(_FAR) if any(k in t for k in self._FAR_KEYS) else list(_NEAR)
                for t in texts]


class FakeChat:
    def __init__(self, reply: str = "", *, raises: bool = False) -> None:
        self.reply = reply
        self.raises = raises
        self.prompts: list[str] = []

    async def complete(self, messages: list[ChatMessage], *, temperature: float = 0.3,
                       max_tokens: int | None = None) -> ChatResult:
        if self.raises:
            raise ConnectionError("Ollama 挂了")
        self.prompts.append(messages[-1].content)
        return ChatResult(content=self.reply, usage=TokenUsage(0, 0, 0), elapsed_ms=1.0)


@pytest.fixture()
def stack(tmp_path: Path) -> tuple[sqlite3.Connection, sqlite3.Connection, sv.SqliteVecStore]:
    know = know_store.connect(tmp_path / "know.db")
    know_store.init_db(know)
    vec = sv.connect(tmp_path / "vectors.db")
    # ensure_ready 对空库是直接放行（漂移校验不管建表），建表要显式走 init_vec_db
    sv.init_vec_db(vec, DIM)
    return know, vec, sv.SqliteVecStore(vec, know, dim=DIM)


def _ltm(know: sqlite3.Connection, store: sv.SqliteVecStore) -> mem.LongTermMemory:
    return mem.LongTermMemory(know=know, store=store, embedder=FakeEmbedder())


# ── 第一层：窗口 ──────────────────────────────────────────────────────


def test_trim_history_keeps_most_recent_in_order() -> None:
    hist = [ChatMessage(role="user", content=f"h{i}" + "0" * 7) for i in range(5)]  # 每条 9 字
    out = mem.trim_history(hist, 20, counter=len)
    assert [m.content[:2] for m in out] == ["h3", "h4"]  # 时间正序、从最新往回
    assert mem.trim_history(hist, 0, counter=len) == []


def test_trim_history_does_not_punch_holes() -> None:
    # 最新一条（c，20 字）就超额度：整窗为空，而不是跳过 c 去留 a、b——
    # 时间线断层比少一条更坏；最终问题走 user 消息不占历史额度，不会因此丢话
    hist = [ChatMessage(role="user", content="a" * 5),
            ChatMessage(role="user", content="b" * 5),
            ChatMessage(role="user", content="c" * 20)]
    assert mem.trim_history(hist, 12, counter=len) == []


# ── 第二层：摘要 ──────────────────────────────────────────────────────


async def test_summarizer_uses_llm_when_alive() -> None:
    chat = FakeChat(reply="用户在做知识库项目，关注断点续传。")
    s = mem.SessionSummarizer(chat=chat)
    out = await s.summarize([ChatMessage(role="user", content="我在做知识库")])
    assert out == "用户在做知识库项目，关注断点续传。"
    assert "对话历史压缩成要点摘要" in chat.prompts[0]


async def test_summarizer_falls_back_to_extractive_and_marks_it() -> None:
    chat = FakeChat(raises=True)
    s = mem.SessionSummarizer(chat=chat)
    out = await s.summarize([
        ChatMessage(role="user", content="u" * 80),
        ChatMessage(role="assistant", content="a" * 80),
    ])
    assert out.startswith("[抽取式摘要]")  # 退化必须可见，不许冒充 LLM 摘要
    assert "u" * 60 in out and "a" * 60 not in out  # 只抽用户发言


async def test_summarizer_empty_history_is_empty_string() -> None:
    assert await mem.SessionSummarizer(chat=FakeChat()).summarize([]) == ""


# ── 第三层：长期事实（真库）──────────────────────────────────────────


async def test_remember_writes_text_and_vector_together(stack) -> None:
    know, _vec, store = stack
    ltm = _ltm(know, store)
    mid = await ltm.remember(1, "用户偏好深色模式")
    row = know.execute("SELECT text, kind FROM memories WHERE id=?", (mid,)).fetchone()
    assert row == ("用户偏好深色模式", "fact")
    assert store.count("vec_personal") == 1


async def test_remember_rejects_blank(stack) -> None:
    know, _vec, store = stack
    with pytest.raises(ValueError):
        await _ltm(know, store).remember(1, "   ")


async def test_recall_backfills_text_and_applies_threshold(stack) -> None:
    know, _vec, store = stack
    ltm = _ltm(know, store)
    await ltm.remember(1, "用户偏好深色模式")
    await ltm.remember(1, "用户每周五写周报")
    hits = await ltm.recall(1, "深色", k=5)  # _NEAR 向量，cos=1 > 0.78
    assert len(hits) == 2
    assert all(h.text for h in hits)  # knn 本身不回文本，这里必须补齐
    assert all(h.source == "vec_personal" for h in hits)
    far = await ltm.recall(1, "无关问题", k=5)  # 正交向量 cos=0 < 0.78
    assert far == []


async def test_recall_skips_orphan_vectors(stack) -> None:
    know, _vec, store = stack
    ltm = _ltm(know, store)
    mid = await ltm.remember(1, "孤立事实")
    know.execute("DELETE FROM memories WHERE id=?", (mid,))  # 人为造孤儿
    assert await ltm.recall(1, "事实", k=3) == []


async def test_forget_removes_both_libraries(stack) -> None:
    know, _vec, store = stack
    ltm = _ltm(know, store)
    mid = await ltm.remember(1, "临时事实")
    assert ltm.forget(mid) == 1
    assert store.count("vec_personal") == 0
    assert know.execute("SELECT COUNT(*) FROM memories").fetchone()[0] == 0


async def test_list_all_scoped_by_kb(stack) -> None:
    know, _vec, store = stack
    ltm = _ltm(know, store)
    await ltm.remember(1, "库一的事实")
    await ltm.remember(2, "库二的事实")
    assert [t for _i, t in ltm.list_all(1)] == ["库一的事实"]


async def test_capture_from_turn_extracts_caps_and_strips_markers(stack) -> None:
    know, _vec, store = stack
    ltm = _ltm(know, store)
    chat = FakeChat(
        reply="1. 用户偏好深色模式\n- 用户使用 Windows 11\n2. 每周要交周报\n3. 多余的一条"
    )
    ids = await ltm.capture_from_turn(chat, 1, question="帮我配置一下", answer="好的", max_facts=3)
    assert len(ids) == 3
    texts = [t for _i, t in ltm.list_all(1)]
    assert texts == ["用户偏好深色模式", "用户使用 Windows 11", "每周要交周报"]


async def test_capture_none_writes_nothing(stack) -> None:
    know, _vec, store = stack
    ltm = _ltm(know, store)
    ids = await ltm.capture_from_turn(FakeChat(reply="NONE"), 1, question="在吗", answer="在")
    assert ids == [] and ltm.list_all(1) == []


async def test_capture_survives_dead_chat(stack) -> None:
    know, _vec, store = stack
    ltm = _ltm(know, store)
    ids = await ltm.capture_from_turn(FakeChat(raises=True), 1, question="q", answer="a")
    assert ids == []  # 写回失败不许把问答响应路径带崩
