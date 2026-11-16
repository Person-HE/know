"""/ask 全链与 /ask/stream 的验收（阶段 8 gate 1 的机制部分）。

整条链在桩上跑：FakeRetriever/FakeChat 从 provider 层整体替换——
这层存在的理由就是「测全链不碰真机」。gate 1 的首 token < 1.5s 是真机数字，
不在桩上装绿。
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import know_rag.api.main as api_main
from know_rag.api.main import AskIn
from know_rag.domain.types import ChatMessage, ChatResult, Hit, TokenUsage
from know_rag.errors import ErrorCode, ExternalFailureError
from know_rag.harness.trace import SIX_SPANS as SIX_SPANS_KEYS
from know_rag.harness.trace import TraceStore

client = TestClient(api_main.build_app())

_DOC1 = "断点续传机制把任务状态序列化后落库，重启时从断点继续执行。"
_DOC2 = "用户偏好存储在 memories 表中，随对话轮次增量更新。"

_GOOD_PAYLOAD = (
    '{"answerable": true, "answer": "断点续传是把状态落库重启后继续 [1]。", "citations": [1]}'
)


def _hit(cid: str, text: str, doc_id: str = "d-1") -> Hit:
    return Hit(chunk_id=cid, doc_id=doc_id, kb_id=1, text=text, score=1.0, source="bm25")


class FakeRetriever:
    def __init__(self, hits: list[Hit] | None = None) -> None:
        self.hits = hits if hits is not None else [_hit("c-1", _DOC1), _hit("c-2", _DOC2, "d-2")]
        self.calls: list[tuple[str, int, int]] = []

    async def search(self, query: str, kb_id: int, k: int) -> list[Hit]:
        self.calls.append((query, kb_id, k))
        return self.hits


class FakeChat:
    """complete 返回固定 RagAnswer JSON（走真 extract/validate 链路）；
    stream 按段产出。两条路分开计数——两档端点各自被谁调过，一眼可查。"""

    def __init__(
        self,
        payload: str = _GOOD_PAYLOAD,
        stream_pieces: tuple[str, ...] = ("断点续传是", "把状态落库", "重启后继续 [1]。"),
    ) -> None:
        self.payload = payload
        self.stream_pieces = stream_pieces
        self.complete_calls = 0
        self.stream_calls = 0

    async def complete(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float = 0.3,
        max_tokens: int | None = None,
    ) -> ChatResult:
        self.complete_calls += 1
        return ChatResult(
            content=self.payload, usage=TokenUsage(100, 30, 130), elapsed_ms=1.0
        )

    async def stream(
        self, messages: list[ChatMessage], *, temperature: float = 0.3
    ) -> AsyncIterator[str]:
        self.stream_calls += 1
        for p in self.stream_pieces:
            yield p


class FailingChat(FakeChat):
    async def complete(
        self,
        messages: list[ChatMessage],
        *,
        temperature: float = 0.3,
        max_tokens: int | None = None,
    ) -> ChatResult:
        raise ExternalFailureError(ErrorCode.AIF002, "模型调用失败", {})


@pytest.fixture()
def wired(tmp_path: Path):
    """把三个 provider 整体换成桩，trace 落进 tmp。返回（store, retriever, chat）。"""
    store = TraceStore(tmp_path / "traces")
    retriever = FakeRetriever()
    chat = FakeChat()
    api_main._bm25_cache.clear()
    orig = (api_main._get_retriever, api_main._get_chat, api_main._get_trace_store)
    api_main._get_retriever = lambda: retriever  # type: ignore[assignment]
    api_main._get_chat = lambda: chat  # type: ignore[assignment]
    api_main._get_trace_store = lambda: store  # type: ignore[assignment]
    yield store, retriever, chat
    api_main._get_retriever, api_main._get_chat, api_main._get_trace_store = orig
    api_main._bm25_cache.clear()


def test_ask_full_chain_returns_citations_and_trace(wired) -> None:
    store, retriever, chat = wired
    r = client.post("/ask", json={"kb_id": 1, "question": "断点续传怎么实现"})
    assert r.status_code == 200
    body = r.json()
    assert body["answerable"] is True
    assert body["degraded"] is False
    assert body["action"] == "keep"
    assert body["citations"] == [{"n": 1, "chunk_id": "c-1", "doc_id": "d-1"}]
    assert chat.complete_calls == 1
    assert retriever.calls[0] == ("断点续传怎么实现", 1, 10)
    # trace 落盘：一行，prompt 版本在列
    records, bad = store.load_all()
    assert bad == 0 and len(records) == 1
    rec = records[0]
    assert rec.prompt_name == "rag" and rec.prompt_version >= 1
    assert rec.retrieved_ids == ["c-1", "c-2"]
    # gate 1 的离线 sanity 版：六段相加不许超过端到端总耗时（span 漏加/错位
    # 就会破这条）。5% 误差口径需要真机数字，桩上只验「分段时间 ⊆ 总时间」。
    assert sum(rec.spans.values()) <= rec.elapsed_ms + 1e-6
    assert set(rec.spans) == set(SIX_SPANS_KEYS)
    assert rec.n_materials == 2
    assert rec.refused is False
    assert rec.usage_completion_tokens == 30


def test_ask_answer_without_any_citation_is_flagged_and_traced(wired) -> None:
    """2026-10-19 演示采集的真缺陷：模型不写 [n] 时，答案照发但响应里没有任何
    字段说明「这条没标注来源」。现在必须同时看得见两处——响应体和 trace。
    默认 keep（不因为没引用就撤回答案），但可见性不是可选项。"""
    store, _retriever, chat = wired
    chat.payload = '{"answerable": true, "answer": "改一行配置就行，重启即生效。", "citations": []}'
    r = client.post("/ask", json={"kb_id": 1, "question": "断点续传"})
    assert r.status_code == 200
    body = r.json()
    assert body["answerable"] is True  # 答案没被撤回
    assert body["citations"] == []
    assert body["citation_missing"] is True
    rec = store.load_all()[0][0]
    assert rec.citation_missing is True
    assert rec.refused is False and rec.action == "keep"


def test_ask_with_citation_is_not_flagged_missing(wired) -> None:
    """反向哨兵：合法引用在场时不许报缺失，否则「无引用率」会假涨到没人信。"""
    store, _retriever, _chat = wired
    body = client.post("/ask", json={"kb_id": 1, "question": "断点续传"}).json()
    assert body["citation_missing"] is False
    assert store.load_all()[0][0].citation_missing is False


def test_ask_stream_done_carries_citation_missing(wired) -> None:
    """流式出口和同步出口必须是同一套账：SSE 的 done 事件漏掉这个字段，
    前端在流式页面上就看不见「来源未验证」。"""
    _store, _retriever, chat = wired
    chat.stream_pieces = ("断点续传是", "把状态落库，重启后继续。")  # 一条引用都没有
    with client.stream("POST", "/ask/stream", json={"kb_id": 1, "question": "断点续传"}) as r:
        events = _collect_sse(r)
    done = events[-1][1]
    assert done["citations"] == []
    assert done["citation_missing"] is True


def test_ask_illegal_citation_is_stripped_and_traced(wired) -> None:
    # 模型答完还带了个指向不存在材料的 [99]：校验剥掉，答案保留，处置落 trace
    store, retriever, chat = wired
    chat.payload = (
        '{"answerable": true, "answer": "断点续传把状态落库 [1]。另见 [99]。", "citations": [1]}'
    )
    r = client.post("/ask", json={"kb_id": 1, "question": "断点续传"})
    assert r.status_code == 200
    body = r.json()
    assert body["action"] == "strip"
    assert "[99]" not in body["answer"]
    assert "[1]" in body["answer"]  # 合法引用保留
    records, _ = store.load_all()
    assert records[0].citations_raw == [1, 99]
    assert records[0].citations_post == [1]


def test_ask_no_hits_refuses_without_model_call(tmp_path: Path) -> None:
    store = TraceStore(tmp_path / "traces")
    retriever = FakeRetriever(hits=[])  # 检索空
    chat = FakeChat()
    api_main._bm25_cache.clear()
    orig = (api_main._get_retriever, api_main._get_chat, api_main._get_trace_store)
    api_main._get_retriever = lambda: retriever  # type: ignore[assignment]
    api_main._get_chat = lambda: chat  # type: ignore[assignment]
    api_main._get_trace_store = lambda: store  # type: ignore[assignment]
    try:
        r = client.post("/ask", json={"kb_id": 1, "question": "随便问"})
    finally:
        api_main._get_retriever, api_main._get_chat, api_main._get_trace_store = orig
        api_main._bm25_cache.clear()
    assert r.status_code == 200
    body = r.json()
    assert body["answerable"] is False
    assert body["degraded"] is True
    assert body["degrade_reason"] == "no_hits"
    assert chat.complete_calls == 0  # 没材料不烧模型——假着答比拒答危险
    records, _ = store.load_all()
    assert records[0].refused is True and records[0].action == "refuse"


def test_ask_model_failure_leaves_error_trace(wired) -> None:
    store, retriever, chat = wired
    api_main._get_chat = lambda: FailingChat()  # type: ignore[assignment]
    r = client.post("/ask", json={"kb_id": 1, "question": "问"})
    assert r.status_code == 500  # AIF002 → SERVER_ERROR，映射表见 errors._HTTP_MAP
    body = r.json()
    assert body["code"] == "AIF002" and body["trace_id"]
    records, _ = store.load_all()
    assert records[0].error is not None and "AIF002" in records[0].error


def _collect_sse(r: object) -> list[tuple[str, dict[str, object]]]:
    events: list[tuple[str, dict[str, object]]] = []
    event = ""
    for line in r.iter_lines():  # type: ignore[attr-defined]
        if line.startswith("event: "):
            event = line[len("event: "):]
        elif line.startswith("data: ") and event:
            events.append((event, json.loads(line[len("data: "):])))
            event = ""
    return events


def test_ask_stream_emits_status_delta_done(wired) -> None:
    store, retriever, chat = wired
    with client.stream("POST", "/ask/stream", json={"kb_id": 1, "question": "断点续传"}) as r:
        assert r.status_code == 200
        assert r.headers["content-type"].startswith("text/event-stream")
        events = _collect_sse(r)
    assert [e for e, _ in events] == ["status", "delta", "delta", "delta", "done"]
    status = events[0][1]
    assert status["materials"] == 2
    assert status["degraded"] is False
    assert status["prompt"] == {"name": "rag", "version": status["prompt"]["version"]}
    done = events[-1][1]
    assert done["refused"] is False
    assert done["action"] == "keep"
    assert done["citations"][0]["n"] == 1
    assert chat.stream_calls == 1 and chat.complete_calls == 0
    # 流式也落 trace
    records, _ = store.load_all()
    assert records[0].n_materials == 2
    assert records[0].answer.endswith("[1]。")


def test_ask_stream_no_hits_refuses(wired) -> None:
    store, retriever, chat = wired
    retriever.hits = []
    with client.stream("POST", "/ask/stream", json={"kb_id": 1, "question": "问"}) as r:
        events = _collect_sse(r)
    assert [e for e, _ in events] == ["status", "delta", "done"]
    done = events[-1][1]
    assert done["refused"] is True
    assert chat.stream_calls == 0  # 没材料不进模型
