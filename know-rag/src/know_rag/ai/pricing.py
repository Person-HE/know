"""真实单价表与成本计算。

本机是 **Ollama 本地推理**：不存在按 token 的 API 账单，因此本地模型的
单价是定义上的 0 USD，不是「查到某厂商报价」。任何没有确凿来源的远端
模型价格一律不写进表里：查不到就返回 ``costUsd=None`` 并说明原因，
绝不编一个看起来合理的数字。
"""
from __future__ import annotations

from dataclasses import dataclass, asdict


@dataclass(frozen=True)
class PriceEntry:
    provider: str
    inputUsdPer1MTokens: float | None
    outputUsdPer1MTokens: float | None
    basis: str
    source: str


_LOCAL_BASIS = "本地 Ollama 推理，不产生按 token 的 API 费用；不含电费与硬件折旧"
_LOCAL_SOURCE = "本机部署事实（127.0.0.1:11434 /api/tags），非外部报价"

PRICE_TABLE: dict[str, PriceEntry] = {
    "qwen2.5:7b": PriceEntry("local-ollama", 0.0, 0.0, _LOCAL_BASIS, _LOCAL_SOURCE),
    "bge-m3": PriceEntry("local-ollama", 0.0, 0.0, _LOCAL_BASIS, _LOCAL_SOURCE),
    "nomic-embed-text": PriceEntry("local-ollama", 0.0, 0.0, _LOCAL_BASIS, _LOCAL_SOURCE),
}


def price_for(model: str) -> PriceEntry | None:
    if not model:
        return None
    if model in PRICE_TABLE:
        return PRICE_TABLE[model]
    base = model.split(":")[0]
    return next((v for k, v in PRICE_TABLE.items() if k.split(":")[0] == base), None)


def compute_cost(prompt_tokens: int, completion_tokens: int, model: str) -> dict:
    """返回成本明细。没有可信单价时 ``costUsd=None``，不填 0 伪装成「免费」。"""
    entry = price_for(model)
    if entry is None:
        return {
            "costUsd": None,
            "pricing": {"provider": "unknown", "inputUsdPer1MTokens": None,
                        "outputUsdPer1MTokens": None,
                        "basis": "单价表未收录该模型，未估算成本",
                        "source": None},
            "breakdown": None,
        }
    inp = entry.inputUsdPer1MTokens
    out = entry.outputUsdPer1MTokens
    if inp is None or out is None:
        return {
            "costUsd": None,
            "pricing": {**asdict(entry), "basis": entry.basis},
            "breakdown": None,
        }
    input_cost = prompt_tokens * inp / 1_000_000
    output_cost = completion_tokens * out / 1_000_000
    return {
        "costUsd": round(input_cost + output_cost, 8),
        "pricing": {**asdict(entry), "basis": entry.basis},
        "breakdown": {
            "inputTokens": prompt_tokens,
            "outputTokens": completion_tokens,
            "inputCostUsd": round(input_cost, 8),
            "outputCostUsd": round(output_cost, 8),
        },
    }


__all__ = ["PRICE_TABLE", "PriceEntry", "price_for", "compute_cost"]
