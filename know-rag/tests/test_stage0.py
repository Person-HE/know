"""阶段 0 验收测试（对应执行手册 `03` 阶段 0 的 gate 清单）。

gate 1 维度 1024 / gate 2 /docs 200 / gate 4 pytest 至少一条通过 / gate 5 /ask 带 X-Trace-Id。
gate 3（mypy --strict 零错误）不在这里，由 `uv run know-rag check` 单独跑。

需要本机 Ollama 在跑的两条测试打了 `requires_ollama` 标记：
`uv run pytest` 默认全跑；没有 Ollama 时用 `uv run pytest -m "not requires_ollama"`，
**不许把网络依赖的测试静默跳过还宣称全绿**——这是「假完成」的一种。
"""

from __future__ import annotations

import math

import pytest
from fastapi.testclient import TestClient

from know_rag.api.main import app
from know_rag.errors import ErrorCode, ExternalFailureError, KnowError
from know_rag.logging import current_trace_id, new_trace_id

requires_ollama = pytest.mark.requires_ollama


client = TestClient(app)


def test_health_reports_stage_honestly() -> None:
    r = client.get("/health")
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] is True
    # 阶段 8 全链接线：检索已接。健康检查跟着事实走，别让它看着比实际能力强。
    assert body["retrieval_enabled"] is True
    assert body["ask_route"] == "bm25"
    assert body["embed_dim"] == 1024


def test_openapi_docs_available() -> None:
    """gate 2：自动接口文档可用。简历里的「可交付性」证据就是这一条 + /docs 页面。"""
    assert client.get("/docs").status_code == 200
    assert client.get("/openapi.json").status_code == 200


def test_trace_id_is_returned_on_error_payload() -> None:
    """错误出口必须带 trace_id，否则用户报障时无从定位。"""

    @app.get("/_boom")
    def _boom() -> None:
        raise ExternalFailureError(ErrorCode.AIF005, "嵌入服务不可用", {"probe": 1})

    r = client.get("/_boom")
    assert r.status_code == 500          # AIF005 → 500，映射表见 errors._HTTP_MAP
    body = r.json()
    assert body["ok"] is False
    assert body["code"] == "AIF005"
    assert body["trace_id"]
    assert body["detail"]["probe"] == 1


def test_error_code_http_mapping() -> None:
    assert KnowError(ErrorCode.AIF001, "超时").http_status == 504   # TS 红线：AI 超时 → 504
    assert KnowError(ErrorCode.AIB001, "库不存在").http_status == 404
    assert KnowError(ErrorCode.AIP001, "参数缺失").http_status == 400


def test_trace_id_unique_and_nonempty() -> None:
    a, b = new_trace_id(), new_trace_id()
    assert a != b and len(a) == 12
    assert current_trace_id() == "-"     # 请求上下文之外没有 trace


def test_question_validation_rejects_empty() -> None:
    r = client.post("/ask", json={"kb_id": 1, "question": ""})
    assert r.status_code == 422           # pydantic 在边界拦住，业务码里不用再判空


@pytest.mark.requires_ollama
def test_embedding_dim_is_1024() -> None:
    """gate 1，且是全局前提：维度进 vec0 的 DDL 字面量，不可回退。"""
    import asyncio

    from know_rag.embedding.ollama_embedder import OllamaEmbedder

    vecs = asyncio.run(OllamaEmbedder().embed(["断点续传与任务状态序列化"]))
    assert len(vecs) == 1
    assert len(vecs[0]) == 1024


@pytest.mark.requires_ollama
def test_bge_m3_output_is_not_unit_norm() -> None:
    """把「为什么必须归一化」钉成一条会失败的测试。

    实测 norm≈26.62。TS 版注释的前提是 nomic 已归一化（norm=1.000000），
    换 bge-m3 后该前提不成立 → `cos = 1 - d²/2` 在未归一化向量上不成立 →
    一切基于分数的阈值/融合/拒答都会错。阶段 2 写 normalize.py 时，
    这条测试就是它的验收依据之一。
    """
    import asyncio

    from know_rag.embedding.ollama_embedder import OllamaEmbedder

    v = asyncio.run(OllamaEmbedder().embed(["测试"]))[0]
    norm = math.sqrt(sum(x * x for x in v))
    assert norm > 1.5, f"若归一化已在 embedder 内部完成，本测试应改为断言 ≈1.0，并更新 01 文档第六节"


@pytest.mark.requires_ollama
def test_ask_returns_answer_with_trace_header() -> None:
    """gate 5：端到端一次真实生成都走得通，且响应头带 X-Trace-Id。"""
    r = client.post("/ask", json={"kb_id": 1, "question": "用一句话说明断点续传解决什么问题"})
    assert r.status_code == 200
    assert r.headers.get("x-trace-id")
    body = r.json()
    assert body["answer"].strip()
    assert body["degraded"] is True                     # 阶段 0 无检索，degraded 必须为真
    assert body["degrade_reason"] == "stage0_no_retrieval"
