"""查询嵌入延迟探针（阶段 5 收口遗留项）。

背景：阶段 2 probe 报表里查询嵌入 p50=1509ms，而阶段 4 sweep 同一链路 p50≈270ms。
两个假设，本脚本分开量：
  A. 冷态/模型换载：qwen 进出显存会把 bge-m3 挤掉，下一次嵌入付整个模型加载。
  B. 端点/批量差异：单条 /api/embed vs 批量 /api/embed 的路径差异。

用法：
    uv run python scripts/probe_embed_latency.py            # 热态连打 20 发
    uv run python scripts/probe_embed_latency.py --gap 600  # 先静默 600s 再打（量 keep_alive 过期）

只读观测，不写库。
"""

from __future__ import annotations

import argparse
import asyncio
import statistics
import time

from know_rag.config import get_settings


async def main_async(n: int, gap_s: int) -> int:
    from know_rag.embedding.ollama_embedder import OllamaEmbedder

    s = get_settings()
    embedder = OllamaEmbedder(s)
    if gap_s:
        print(f"[probe] 先静默 {gap_s}s（量 keep_alive 过期后的首发代价）…", flush=True)
        await asyncio.sleep(gap_s)
    times: list[float] = []
    for i in range(n):
        t0 = time.perf_counter()
        vecs = await embedder.embed([f"延迟探针第 {i} 发：检索评测为什么先于优化。"])
        times.append((time.perf_counter() - t0) * 1000)
        if not vecs or not vecs[0]:
            print(f"[probe] 第 {i} 发返回空向量——链路有问题，中止")
            return 1
    times_sorted = sorted(times)
    n_ = len(times_sorted)
    print(f"[probe] {n_} 发单条嵌入逐发(ms)：{[round(t, 1) for t in times]}")
    print(
        f"[probe] p50={times_sorted[max(0, (n_ + 1) // 2 - 1)]:.1f} "
        f"p95={times_sorted[max(0, int(n_ * 0.95)) - 1]:.1f} "
        f"max={times_sorted[-1]:.1f} mean={statistics.fmean(times):.1f}"
    )
    if times[0] > 1000 and statistics.fmean(times[1:]) < 500:
        print("[probe] 判读：首发显著贵于后续 = 冷态加载（keep_alive 到期或被挤显存），"
              "不是稳态延迟。")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(prog="probe_embed_latency")
    ap.add_argument("--n", type=int, default=20)
    ap.add_argument("--gap", type=int, default=0, help="先静默多少秒再开始打")
    args = ap.parse_args()
    return asyncio.run(main_async(args.n, args.gap))


if __name__ == "__main__":
    raise SystemExit(main())
