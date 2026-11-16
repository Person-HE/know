"""流式首 token 延迟探针（阶段 8 gate 1：首个 delta < 1.5s）。

跑法（需要服务在跑：uv run know-rag up；需要卡空闲）：
    uv run python scripts/probe_first_token.py

口径：TTFT = 从发出 POST 到收到**第一个非 status 事件**（即第一段正文 delta）
的墙钟时间。status 事件里是检索信息，检索完成的时刻对用户也是可见进度，
所以两个数都报：TTFB（首个 status）与 TTFT（首个 delta）。
N 次采样各报，不做平均掩盖——p95 用最近邻秩，与 trace 聚合同一口径。
"""

from __future__ import annotations

import sys
import time

import httpx

from know_rag.config import get_settings
from know_rag.logging import ensure_utf8_stdout

ensure_utf8_stdout()

QUESTION = "自媒体创作 SOP 平台是做什么的"  # 语料真有答案（probe 档 bm25 30+）
N = 5


def main() -> int:
    s = get_settings()
    url = f"http://{s.host}:{s.port}/ask/stream"
    ttfbs: list[float] = []
    ttfts: list[float] = []
    dones = 0
    with httpx.Client(timeout=300.0) as client:
        for i in range(N):
            t0 = time.perf_counter()
            ttfb = ttft = -1.0
            with client.stream(
                "POST", url, json={"kb_id": 1, "question": QUESTION}
            ) as resp:
                if resp.status_code != 200:
                    print(f"[ttft] 第 {i + 1} 次 FAIL status={resp.status_code}")
                    return 1
                event = ""
                for line in resp.iter_lines():
                    if line.startswith("event:"):
                        event = line[6:].strip()
                        continue
                    if line.startswith("data:") and event:
                        now = time.perf_counter() - t0
                        if event == "status" and ttfb < 0:
                            ttfb = now
                        elif event == "delta" and ttft < 0:
                            ttft = now
                        elif event == "done":
                            dones += 1
                        event = ""
            ttfbs.append(ttfb)
            ttfts.append(ttft)
            print(
                f"[ttft] 第 {i + 1} 次：TTFB(status)={ttfbs[-1]:.2f}s"
                f"  TTFT(delta)={ttfts[-1]:.2f}s"
            )

    if dones != N:
        print(f"[ttft] FAIL 只收到 {dones}/{N} 个 done 事件——流不完整，数字不作数")
        return 1

    def p95(vals: list[float]) -> float:
        srt = sorted(vals)
        import math

        idx = max(1, math.ceil(0.95 * len(srt)))
        return srt[idx - 1]

    print(f"[ttft] TTFB  各次：{[round(v, 2) for v in ttfbs]}  p95={p95(ttfbs):.2f}s")
    print(f"[ttft] TTFT  各次：{[round(v, 2) for v in ttfts]}  p95={p95(ttfts):.2f}s")
    gate = p95(ttfts) < 1.5
    print(f"[ttft] gate（TTFT p95 < 1.5s）：{'通过' if gate else '未通过'}")
    return 0 if gate else 1


if __name__ == "__main__":
    sys.exit(main())
