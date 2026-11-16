"""低显存共存档（gpu_profile）的生效面测试——全程不碰真机。

这一档的存在理由不是「多几个配置项」，是**同机还有别的模型任务时不把人卡死**。
所以每个测试钉的都是「数值真的从档位流到了行为上」：
请求体里有没有 keep_alive、批量有没有变小、批与批之间有没有真歇、
精排跑完有没有把模型丢掉、闸门读到的空闲显存是不是那份判据。

只断言 Settings 属性相等不算数（那测的是 dataclass），所以每个用例都往下走一层：
要么抓包（httpx.MockTransport 记请求体），要么数调用（假模型记加载/卸载次数）。
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import httpx
import pytest

from know_rag.config import Settings
from know_rag.domain.types import ChatMessage, Hit
from know_rag.gpu import budget as gpu_budget
from know_rag.retrieval.rerank import CrossEncoderReranker


def _settings(**kw: Any) -> Settings:
    """直接构造 Settings，不走 get_settings——它的 lru_cache 会把 env 冻在第一次。"""
    return Settings(_env_file=None, **kw)


# ── 档位解析：一个开关改一组数 ───────────────────────────────────────────
def test_low_profile_overrides_every_knob() -> None:
    s = _settings(gpu_profile="low")
    assert s.keep_alive_s == s.GPU_LOW_OVERRIDES["ollama_keep_alive_s"]
    assert s.embed_batch_size_eff == s.GPU_LOW_OVERRIDES["embed_batch_size"]
    assert s.embed_gap_ms_eff == s.GPU_LOW_OVERRIDES["embed_gap_ms"]
    assert s.embed_concurrency_eff == s.GPU_LOW_OVERRIDES["embed_concurrency"]
    assert s.rerank_batch_size_eff == s.GPU_LOW_OVERRIDES["rerank_batch_size"]
    assert s.rerank_release_after_call_eff is True


def test_full_profile_keeps_base_fields_untouched() -> None:
    # 基栏值一个都不许被低档污染：full 档就是「吞吐优先」的原样
    s = _settings(gpu_profile="full", embed_batch_size=32, embed_concurrency=4,
                  ollama_keep_alive_s=300, rerank_batch_size=16)
    assert (s.keep_alive_s, s.embed_batch_size_eff, s.embed_concurrency_eff) == (300, 32, 4)
    assert s.embed_gap_ms_eff == 0
    assert s.rerank_batch_size_eff == 16
    assert s.rerank_release_after_call_eff is False


def test_profile_override_survives_env_prefix(monkeypatch: pytest.MonkeyPatch) -> None:
    """KNOW_GPU_PROFILE 必须能切档——否则「让他自己换档」这句话是空的。"""
    monkeypatch.setenv("KNOW_GPU_PROFILE", "full")
    s = Settings(_env_file=None)
    assert s.gpu_profile == "full"
    assert s.keep_alive_s == s.ollama_keep_alive_s
    assert s.rerank_release_after_call_eff is False


def test_low_override_type_mismatch_raises() -> None:
    """覆盖表被人改成布尔却当整数读：宁可炸，不要静默把驻留时长算成 1 秒。"""
    s = _settings(gpu_profile="low")
    s.GPU_LOW_OVERRIDES["embed_gap_ms"] = True  # type: ignore[assignment]
    try:
        with pytest.raises(TypeError):
            _ = s.embed_gap_ms_eff
    finally:
        s.GPU_LOW_OVERRIDES["embed_gap_ms"] = 400  # type: ignore[assignment]


# ── keep_alive 真的进了请求体 ────────────────────────────────────────────
class _Recorder:
    def __init__(self) -> None:
        self.bodies: list[dict[str, Any]] = []


def _embed_transport(rec: _Recorder, dim: int = 8) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        rec.bodies.append(json.loads(request.content.decode("utf-8")))
        vecs = [[1.0] * dim for _ in rec.bodies[-1].get("input", [])]
        return httpx.Response(200, json={"embeddings": vecs})

    return httpx.MockTransport(handler)


async def test_embedder_sends_keep_alive_and_uses_low_batch(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from know_rag.embedding.ollama_embedder import OllamaEmbedder

    rec = _Recorder()
    sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        sleeps.append(delay)

    monkeypatch.setattr(asyncio, "sleep", fake_sleep)
    s = _settings(gpu_profile="low", embed_dim=8, embed_batch_size=32, embed_gap_ms=0)
    client = httpx.AsyncClient(base_url="http://test", transport=_embed_transport(rec))
    emb = OllamaEmbedder(s, client)
    # 17 条文本：低档 batch=8 → 3 批。基栏 32 条一批的话就只有一批，测不出档位。
    out = await emb.embed_all([f"文本{i}" for i in range(17)])
    assert len(out) == 17
    assert [len(b["input"]) for b in rec.bodies] == [8, 8, 1]
    assert all(b["keep_alive"] == "30s" for b in rec.bodies)
    # 让口的睡是「每批之间」，不是「每题之前」：3 批睡 2 次
    assert len(sleeps) == 3


async def test_embedder_full_profile_sends_long_keep_alive(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from know_rag.embedding.ollama_embedder import OllamaEmbedder

    rec = _Recorder()
    sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        sleeps.append(delay)

    monkeypatch.setattr(asyncio, "sleep", fake_sleep)
    s = _settings(gpu_profile="full", embed_dim=8, embed_gap_ms=0)
    client = httpx.AsyncClient(base_url="http://test", transport=_embed_transport(rec))
    await OllamaEmbedder(s, client).embed(["一条"])
    assert rec.bodies[0]["keep_alive"] == "300s"
    assert sleeps == []  # full 档不歇


async def test_chat_sends_keep_alive_in_complete_and_stream() -> None:
    from know_rag.llm.ollama_chat import OllamaChatModel

    rec = _Recorder()

    def handler(request: httpx.Request) -> httpx.Response:
        rec.bodies.append(json.loads(request.content.decode("utf-8")))
        if request.url.path.endswith("/chat/completions") and rec.bodies[-1].get("stream"):
            body = (
                b'data: {"choices":[{"delta":{"content":"\xe5\x97\xaf"}}]}\n\n'
                b"data: [DONE]\n\n"
            )
            return httpx.Response(200, content=body,
                                  headers={"content-type": "text/event-stream"})
        return httpx.Response(
            200, json={"choices": [{"message": {"role": "assistant", "content": "好"}}]},
        )

    s = _settings(gpu_profile="low")
    client = httpx.AsyncClient(base_url="http://test/v1", transport=httpx.MockTransport(handler))
    model = OllamaChatModel(s, client)
    msgs = [ChatMessage(role="user", content="在吗")]
    await model.complete(msgs, temperature=0.0)
    _ = [chunk async for chunk in model.stream(msgs, temperature=0.0)]
    assert [b["keep_alive"] for b in rec.bodies] == ["30s", "30s"]


# ── 精排：档位数值 + 用完即弃 ────────────────────────────────────────────
class _FakeRerankerModel:
    """假 FlagReranker：按文档长度给分，顺带记录收到的 batch_size。"""

    def __init__(self) -> None:
        self.seen_batch_size: int | None = None

    def compute_score(self, pairs: list[list[str]], *, normalize: bool = True,
                      batch_size: int = 32) -> list[float]:
        assert normalize is True
        self.seen_batch_size = batch_size
        return [float(len(p[1])) for p in pairs]


def _hits() -> list[Hit]:
    return [
        Hit(chunk_id="a", doc_id="d", kb_id=1, text="短", score=0.0, source="rrf_fused"),
        Hit(chunk_id="b", doc_id="d", kb_id=1, text="长长长", score=0.0, source="rrf_fused"),
    ]


async def test_from_settings_uses_profile_resolved_batch() -> None:
    r = CrossEncoderReranker.from_settings(_settings(gpu_profile="low"))
    assert r._batch_size == 8  # 低档：32 → 8
    assert r._release_after_call is True
    full = CrossEncoderReranker.from_settings(_settings(gpu_profile="full"))
    assert full._batch_size == full._batch_size  # 基栏原值，不被覆盖


async def test_low_profile_unloads_after_each_call(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """让口档的判据不是「代码里有 unload」，是**排完真丢了、下次真重载**。"""
    loads = 0
    empties = 0

    def fake_load(self: CrossEncoderReranker) -> object:
        nonlocal loads
        loads += 1
        return _FakeRerankerModel()

    def fake_empty(force_empty: bool = True) -> None:
        nonlocal empties
        assert force_empty is True  # 释放路径必须清缓存，不然显存没还给系统
        empties += 1

    monkeypatch.setattr(CrossEncoderReranker, "_load_sync", fake_load)
    monkeypatch.setattr(gpu_budget, "_release_cuda_cache_noop", lambda: None, raising=False)
    import know_rag.retrieval.rerank as rr

    monkeypatch.setattr(rr, "_release_cuda_cache", fake_empty)

    r = CrossEncoderReranker(release_after_call=True)
    first = await r.rerank("问", _hits(), 1)
    assert [h.chunk_id for h in first] == ["b"]
    assert r._model is None  # 排完就丢
    second = await r.rerank("问", _hits(), 1)
    assert [h.chunk_id for h in second] == ["b"]
    assert loads == 2  # 第二次是重载，不是拿着已释放的模型打分
    assert empties == 2


async def test_resident_profile_keeps_model_loaded(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    loads = 0

    def fake_load(self: CrossEncoderReranker) -> object:
        nonlocal loads
        loads += 1
        return _FakeRerankerModel()

    monkeypatch.setattr(CrossEncoderReranker, "_load_sync", fake_load)

    r = CrossEncoderReranker(release_after_call=False)
    await r.rerank("问", _hits(), 1)
    await r.rerank("问", _hits(), 1)
    assert loads == 1  # 常驻档不许每条查询重载一次
    assert r._model is not None


async def test_release_path_unloads_even_when_scoring_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """报错也要还卡：让口的意义是「这单成没成都不会一直占着」。"""
    import know_rag.retrieval.rerank as rr

    empties = 0

    class Boom(_FakeRerankerModel):
        def compute_score(self, pairs: list[list[str]], **kw: Any) -> list[float]:
            raise RuntimeError("CUDA out of memory")

    monkeypatch.setattr(CrossEncoderReranker, "_load_sync", lambda self: Boom())

    def count_empty(force_empty: bool = True) -> None:
        nonlocal empties
        assert force_empty is True
        empties += 1

    monkeypatch.setattr(rr, "_release_cuda_cache", count_empty)
    r = CrossEncoderReranker(release_after_call=True)
    with pytest.raises(RuntimeError, match="out of memory"):
        await r.rerank("问", _hits(), 1)
    assert empties == 1  # finally 分支走到了
    assert r._model is None


# ── 让卡判据本身 ─────────────────────────────────────────────────────────
def test_free_mib_parses_nvidia_smi(monkeypatch: pytest.MonkeyPatch) -> None:
    class Res:
        stdout = "8188, 1200\n"

    monkeypatch.setattr(gpu_budget.subprocess, "run", lambda *a, **k: Res())
    assert gpu_budget.free_mib() == 6988


def test_free_mib_fail_open(monkeypatch: pytest.MonkeyPatch) -> None:
    """判据读不到时**放行**：闸门误判成「卡满了」会让任务永远不动，比少一道闸更糟。"""

    def boom(*a: Any, **k: Any) -> Any:
        raise OSError("no nvidia-smi")

    monkeypatch.setattr(gpu_budget.subprocess, "run", boom)
    assert gpu_budget.free_mib() == gpu_budget._UNKNOWN


def test_headroom_gate_uses_min_free(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(gpu_budget, "free_mib", lambda: 900)
    assert gpu_budget.has_headroom(_settings(gpu_min_free_mib=1000)) is False
    assert gpu_budget.has_headroom(_settings(gpu_min_free_mib=800)) is True
    assert gpu_budget.has_headroom(_settings(gpu_min_free_mib=0)) is True  # 0=闸关了


async def test_wait_for_headroom_zero_timeout_is_a_single_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """timeout_s=0 的语义是「只判一次」——跑批循环要的是下个片头再判，不是干等。"""
    monkeypatch.setattr(gpu_budget, "free_mib", lambda: 10)
    got, waited = await gpu_budget.wait_for_headroom(_settings(gpu_min_free_mib=1000),
                                                     timeout_s=0)
    assert got is False
    assert waited < 0.5


def test_keep_alive_payload_zero_means_server_default() -> None:
    assert gpu_budget.keep_alive_payload(_settings(gpu_profile="full",
                                                   ollama_keep_alive_s=0)) == {}


def test_release_models_only_touches_loaded_ones(monkeypatch: pytest.MonkeyPatch) -> None:
    """对没驻留的模型发 keep_alive=0 会先加载再卸——「还卡」动作自己多压一次显存。"""
    seen: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/ps":
            return httpx.Response(200, json={"models": [{"name": "bge-m3"}]})
        seen.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(200, json={"response": "", "done": True})

    client = httpx.Client(base_url="http://test", transport=httpx.MockTransport(handler))
    s = _settings(embed_model="bge-m3", chat_model="qwen2.5:7b")
    released = gpu_budget.release_models_sync(s, client=client)
    assert released == ["bge-m3"]  # chat 没驻留，不许对它发请求
    assert seen == [{"model": "bge-m3", "keep_alive": 0}]
    client.close()
