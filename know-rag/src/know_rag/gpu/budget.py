"""显存让口：把「同机共存」从一个口头约定变成代码里的判据。

为什么单独一层：占卡的动作散在三个地方（批量嵌入、扫参跑批、精排前向），
每一处都要回答同样两个问题——**现在能不能开新活儿**、**这波干完怎么把显存还回去**。
写在各处就是三份口径，哪天漏改一处就又变成「我跑起来把你卡满了」。

三个入口：
- `free_mib()`：问 nvidia-smi 要空闲显存。拿不到就放行——闸门误判成「卡被占满」
  会让任务永远不动，比少一道闸更糟。
- `has_headroom()` / `wait_for_headroom()`：判据与等待，阈值来自 Settings.gpu_min_free_mib。
- `release_models()`：把 Ollama 侧驻留的模型请出去。走原生 `/api/generate` +
  `keep_alive=0`，因为请求体里的 `keep_alive` 只能**声明**期望驻留时长，
  立刻还卡只有这一条路（它是否被 /v1 透传是真机事实，见 DEVLOG 的真机验证）。

这一层不做的事：不决定「跑多少题」。占空比是任务自己的策略（sweep_budgeted 的
--busy-s），这里只提供「该不该现在开工」和「干完还卡」两个动作。

本模块是生产级工具（被真实嵌入客户端 `embedding/ollama_embedder.py` 调用），
已从历史 `harness/` 包迁出——`harness/` 现仅承载离线评测/agent 工具，
不再被生产 FastAPI 进程 import。
"""

from __future__ import annotations

import asyncio
import subprocess
import time
from typing import Any

import httpx
import structlog

from know_rag.config import Settings, get_settings

log = structlog.get_logger("gpu.budget")

# 查不到显存时的返回值：大到永远放行。理由见模块 docstring。
_UNKNOWN = 10**9


def free_mib() -> int:
    """空闲显存 MiB（total - used）。无卡、无驱动、nvidia-smi 超时都返回放行值。"""
    try:
        res = subprocess.run(  # noqa: S603  # 固定命令与固定参数，无用户输入
            ["nvidia-smi", "--query-gpu=memory.total,memory.used",
             "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            timeout=5,
            check=True,
        )
        first = res.stdout.strip().splitlines()[0]
        total_raw, used_raw = first.split(",")
        return int(total_raw.strip()) - int(used_raw.strip())
    except Exception as exc:  # noqa: BLE001  # 判据失败不许把任务带崩
        log.debug("gpu.probe_unavailable", cause=type(exc).__name__, message=str(exc)[:120])
        return _UNKNOWN


def has_headroom(s: Settings | None = None) -> bool:
    target = s or get_settings()
    if target.gpu_min_free_mib <= 0:
        return True  # 阈值 0 = 明确关掉这道闸
    return free_mib() >= target.gpu_min_free_mib


def waited_for_headroom_sync(s: Settings, *, timeout_s: float) -> tuple[bool, float]:
    """同步版等卡（脚本里没有 loop 时用）。返回 (是否等到, 等了多久)。"""
    t0 = time.perf_counter()
    while not has_headroom(s):
        if time.perf_counter() - t0 >= timeout_s:
            return False, time.perf_counter() - t0
        time.sleep(s.gpu_poll_s)
    return True, time.perf_counter() - t0


async def wait_for_headroom(s: Settings, *, timeout_s: float = 0.0) -> tuple[bool, float]:
    """异步版等卡（跑批循环里用，不阻塞事件循环）。

    timeout_s=0 表示「只判一次不等」——批量任务更常要这个：等到下个片头再判，
    比在 loop 里干等把整条链压住更清楚。
    """
    t0 = time.perf_counter()
    while not has_headroom(s):
        if timeout_s <= 0 or time.perf_counter() - t0 >= timeout_s:
            return False, time.perf_counter() - t0
        await asyncio.sleep(s.gpu_poll_s)
    return True, time.perf_counter() - t0


def loaded_models(s: Settings, *, client: httpx.Client | None = None) -> list[str]:
    """Ollama 当前驻留的模型名。服务没起 → 空表（没什么可还的）。"""
    own = client is None
    cli = client or httpx.Client(base_url=s.ollama_base_url, timeout=5.0)
    try:
        data: dict[str, Any] = cli.get("/api/ps").json()
        models = data.get("models") or []
        return [str(m.get("name", "")) for m in models if m]
    except Exception as exc:  # noqa: BLE001  # 没起就当没驻留
        log.debug("gpu.ps_unavailable", cause=type(exc).__name__)
        return []
    finally:
        if own:
            cli.close()


def release_models_sync(
    s: Settings, *, names: list[str] | None = None, client: httpx.Client | None = None
) -> list[str]:
    """同步版：把驻留模型请出显存，返回请掉的名字。

    实现是 `keep_alive=0` 的一次 generate 请求——这是 Ollama 官方给的立即卸载入口。
    它对未加载的模型也会先载再卸，所以只对 `/api/ps` 里真在的那几个发，
    否则「还卡」动作本身会多压一次显存，正好违背这一层的存在理由。
    """
    if names is None and client is None:
        names = loaded_models(s)
    elif names is None:
        names = loaded_models(s, client=client)
    released: list[str] = []
    own = client is None
    cli = client or httpx.Client(base_url=s.ollama_base_url, timeout=20.0)
    try:
        for name in names:
            if not name:
                continue
            try:
                cli.post("/api/generate", json={"model": name, "keep_alive": 0})
                released.append(name)
            except Exception as exc:  # noqa: BLE001  # 请不动不是失败：下片再试
                log.warn("gpu.release_failed", model=name, cause=type(exc).__name__)
    finally:
        if own:
            cli.close()
    if released:
        log.info("gpu.released", models=released, free_mib=free_mib())
    return released


async def release_models(
    s: Settings, *, names: list[str] | None = None, client: httpx.Client | None = None
) -> list[str]:
    """异步包装：跑批循环收尾用（to_thread 里做同步 IO，别把 loop 卡住）。"""
    return await asyncio.to_thread(release_models_sync, s, names=names, client=client)


def keep_alive_payload(s: Settings) -> dict[str, Any]:
    """请求体里带上的驻留声明。0 = 交回服务端缺省（不写这个字段）。"""
    secs = s.keep_alive_s
    return {} if secs <= 0 else {"keep_alive": f"{secs}s"}
