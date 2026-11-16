"""显存共存实测（阶段 5 gate 4）：reranker 常驻时 bge-m3 + qwen2.5:7b 并存的真实读数。

跑法（**只在本人放行、后台不用卡的时候跑**）：
    HF_ENDPOINT=https://hf-mirror.com uv run python scripts/probe_vram_coexist.py

步骤：加载 reranker 并跑一次前向使其常驻 → 触发一次嵌入（Ollama 载 bge-m3）→
触发一次生成（Ollama 载 qwen）→ 每 2s 采样 nvidia-smi，打三方都在时的峰值。
超 8G 就如实报 OOM/挤卡过程，这就是错峰策略的实测依据。
"""

from __future__ import annotations

import asyncio
import subprocess
import time


def sample_vram_miib() -> int:
    out = subprocess.run(
        ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
        capture_output=True, text=True, check=True,
    )
    return int(out.stdout.strip().splitlines()[0])


async def main_async() -> int:
    import httpx

    from know_rag.config import get_settings
    from know_rag.retrieval.rerank import CrossEncoderReranker

    s = get_settings()
    readings: list[tuple[str, int]] = []

    # 刻意不用 from_settings：本探针量的是「reranker 常驻」这一最坏情况，
    # 低显存档会排完就 unload，峰值就测不到了。
    r = CrossEncoderReranker(model_name=s.rerank_model, batch_size=s.rerank_batch_size)
    from know_rag.domain.types import Hit

    probe_hit = Hit(chunk_id="p", doc_id="d", kb_id=1, text="共存探针段落。",
                    score=0.0, source="rrf_fused")
    await r.rerank("共存探针查询？", [probe_hit], 1)
    readings.append(("reranker 常驻", sample_vram_miib()))

    async with httpx.AsyncClient(base_url=s.ollama_base_url, timeout=180.0) as oc:
        resp = await oc.post("/api/embed", json={"model": s.embed_model, "input": ["共存探针"]})
        resp.raise_for_status()
        readings.append(("加 bge-m3 已载", sample_vram_miib()))

        resp = await oc.post(
            "/api/chat",
            json={"model": s.chat_model,
                  "messages": [{"role": "user", "content": "说一个字"}],
                  "stream": False},
        )
        resp.raise_for_status()
        readings.append(("加 qwen 已载", sample_vram_miib()))

    # 三方都在的时候再连续采 6 秒，抓瞬时峰值
    peak = max(v for _, v in readings)
    t_end = time.perf_counter() + 6.0
    while time.perf_counter() < t_end:
        peak = max(peak, sample_vram_miib())
        await asyncio.sleep(2.0)

    for label, v in readings:
        print(f"[vram] {label}: {v} MiB")
    print(f"[vram] 三方并存峰值: {peak} MiB / 总 8188 MiB")
    if peak > 8188 * 0.95:
        print("[vram] 判读：逼近/超过卡容量——并存不可行，错峰策略（unload 或串行加载）为必须")
    else:
        print("[vram] 判读：尚有富余，可并存；但注意本人后台任务另计时要重测")
    await r.unload()
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main_async()))
