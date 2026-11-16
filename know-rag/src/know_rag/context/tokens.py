"""卡 13：token 计数——预算层唯一的记账单位。

为什么不能用字符数记账：中文 1 字符 ≈ 1.5 token、英文 ≈ 0.25 token，同一串
「1000 字符」实际体量能差 6 倍；预算若按字符算，中英混排的 prompt 要么白白浪费
要么实际超长被服务端截。卡 13 的账就是「先把尺子做准，后面每一层都用它」。

本机实测过的两条路（DEVLOG 阶段 6 有记录）：
- Ollama 0.13.5 的 `/api/tokenize` 返回 **404**——想在本地拿真分词只有两条腿：
  自己装 tokenizer，或者读响应里的 usage。
- tiktoken cl100k_base 离线可用（编码文件已在本地缓存），于是选它做**事前的尺子**。
  注意 qwen2.5 的真实 tokenizer 与 cl100k 并不一致，这里要的不是「绝对精确」而是
  「统一、可复现、无需 GPU」——偏差由事后 usage 记账校准，见下。

三件产出，各管一段时间线：
- `count_tokens`：事前。给预算/打包/裁剪全部环节用。
- `estimate_tokens`：退化路径。tiktoken 不可用（缓存丢失、离线首启）时兜底，
  口径 cjk/1.5 + 其余/4，与 eval.runner.CHARS_PER_TOKEN_ESTIMATE 同源，沿用 TS 版
  TokenEstimator（该口径 TS 版就未验证过，这里保持「估算」身份不许冒充实测）。
- `record_usage_deviation`：事后。Ollama 响应带真实 prompt 用量，把「估算 vs 真实」
  的偏差率打进结构化日志——若 cl100k 对 qwen 系统性偏差超过一成，收紧预算倍数的
  依据就是这条曲线，而不是视而不见。这是可观测五要素里「估算偏差率」的落点。
"""

from __future__ import annotations

import math
from functools import lru_cache
from typing import Any

import structlog

log = structlog.get_logger(__name__)

# 估算口径常量（非阈值，是单位换算）：cjk 字符 1.5 字/token、其余 4 字/token。
# 与 eval.runner.CHARS_PER_TOKEN_ESTIMATE=1.5 同源；runner 那边是评测报表的粗算，
# 这里是运行时的兜底尺子，两处刻意不互相 import（context 不该依赖 eval）。
CJK_CHARS_PER_TOKEN = 1.5
OTHER_CHARS_PER_TOKEN = 4.0

# CJK 判定范围：统一汉字基本区 + 扩展 A + 中日韩标点 + 全角 forms。
_CJK_RANGES: tuple[tuple[int, int], ...] = (
    (0x3000, 0x303F),  # CJK 标点（。、「）
    (0x3400, 0x4DBF),  # 扩展 A
    (0x4E00, 0x9FFF),  # 基本区
    (0xFF00, 0xFFEF),  # 全角 ASCII/半角片假名
)


def _is_cjk(ch: str) -> bool:
    cp = ord(ch)
    return any(lo <= cp <= hi for lo, hi in _CJK_RANGES)


@lru_cache(maxsize=1)
def _encoding() -> Any | None:
    """tiktoken 编码器；任何失败（库缺失、离线取不到缓存）都返回 None 走估算。

    lru_cache 不只是省时间：cl100k 首次 get_encoding 要读几十 MB 缓存文件，
    每次 count 都重读会把预算层变成 IO 层。
    """
    try:
        import tiktoken
    except ImportError:
        return None
    try:
        return tiktoken.get_encoding("cl100k_base")
    except Exception:  # 缓存缺失且无法下载：宁走估算，不许把检索链路拖挂
        return None


def real_tokenizer_available() -> bool:
    return _encoding() is not None


def count_tokens(text: str) -> int:
    """事前尺子：优先真实分词，退化为估算。返回值恒 >= 0。"""
    if not text:
        return 0
    enc = _encoding()
    if enc is None:
        return estimate_tokens(text)
    return len(enc.encode(text, disallowed_special=()))


def estimate_tokens(text: str) -> int:
    """兜底估算：cjk 每 1.5 字记 1 token，其余每 4 字记 1，向上取整。

    向上取整是纪律：估算只能**偏保守**（多算），少算会让实际 prompt 超长，
    回到「服务端尾部截断」这个本阶段要消灭的故障模式。
    """
    if not text:
        return 0
    cjk = sum(1 for ch in text if _is_cjk(ch))
    other = len(text) - cjk
    return math.ceil(cjk / CJK_CHARS_PER_TOKEN + other / OTHER_CHARS_PER_TOKEN)


def estimate_deviation(estimated: int, actual: int) -> float:
    """(actual - estimated) / estimated。estimated<=0 时无意义记 0。

    正数=估算偏小（危险方向，预算会超），负数=估算偏大（浪费窗口）。
    """
    if estimated <= 0:
        return 0.0
    return (actual - estimated) / estimated


def record_usage_deviation(*, section: str, estimated: int, actual: int) -> float:
    """事后记账入口：把某段 prompt 的估算 vs 真实用量偏差打进日志，返回偏差率。

    section 取「system/history/chunks/question/total」之一——分段打才看得出
    偏差主要来自哪段（中英混排的代码块最容易骗过字符估算）。
    """
    dev = estimate_deviation(estimated, actual)
    log.info("token_estimate_deviation", section=section, estimated=estimated,
             actual=actual, deviation=round(dev, 4))
    return dev
