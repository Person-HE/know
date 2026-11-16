"""成本估算：真实 token 计数 + 真实分块数 + 单价表，返回可审计明细。

取代原先的 ``len(text)//4`` 与硬编码 ``200`` 完成 token。
任何拿不到真实计数的情况都标注 ``available=False`` 与原因，
不做「估算值兜底」——这与项目「宁可说不知道，也不编数字」的红线一致。
"""
from __future__ import annotations

from typing import Any

from know_rag.ai.pricing import compute_cost
from know_rag.ai.provider import ProviderService
from know_rag.ai.services import ChunkService
from know_rag.ai.tokens import TokenCounter
from know_rag.config import get_settings

TASK_TYPES = ("distill", "chat", "embed")


def estimate(
    text: str,
    *,
    task_type: str = "chat",
    model: str | None = None,
    docs: dict | None = None,
    chunk_service: ChunkService | None = None,
    token_counter: TokenCounter | None = None,
    provider: ProviderService | None = None,
    max_output_tokens: int | None = None,
) -> dict:
    provider = provider or ProviderService()
    counter = token_counter or TokenCounter(provider)
    cfg = provider.config
    s = get_settings()
    if task_type not in TASK_TYPES:
        raise ValueError(f"taskType must be one of {TASK_TYPES}")

    is_embed = task_type == "embed"
    resolved_model = model or (cfg.embed_model if is_embed else cfg.chat_model)
    detail: dict[str, Any] = {}

    if is_embed and docs is not None and chunk_service is not None:
        chunks = chunk_service.chunks(docs)
        chunk_texts = [str(c.get("text") or "") for c in chunks]
        counted = counter.count_many(chunk_texts, model=resolved_model)
        prompt_tokens = counted.tokens or 0
        detail["chunks"] = {
            "chunkCount": len(chunks),
            "totalChars": sum(len(t) for t in chunk_texts),
            "tokenTotal": counted.tokens,
            "tokenCountAvailable": counted.available,
            "method": counted.method,
            "batches": counted.batches,
            "reason": counted.reason,
        }
        detail["tokenCount"] = counted.as_dict()
        completion_tokens = 0
        completion_basis = "嵌入任务不产生输出 token"
    else:
        counted = counter.count(text or "", model=resolved_model,
                                kind="embed" if is_embed else "chat")
        prompt_tokens = counted.tokens or 0
        detail["tokenCount"] = counted.as_dict()
        if is_embed:
            completion_tokens = 0
            completion_basis = "嵌入任务不产生输出 token"
        elif max_output_tokens is not None and max_output_tokens >= 0:
            completion_tokens = int(max_output_tokens)
            completion_basis = "调用方显式给定 maxOutputTokens"
        else:
            completion_tokens = int(s.ctx_output_reserve)
            completion_basis = ("调用方未给 maxOutputTokens，采用 config.ctx_output_reserve "
                                "作为配置化的输出预算上界（不是对实际输出长度的预测）")

    total_tokens = prompt_tokens + completion_tokens
    cost = compute_cost(prompt_tokens, completion_tokens, resolved_model)

    available = bool(counted.available)
    return {
        # ── 前端 CostEstimateResponse 契约字段 ──────────────────────────
        "estimatedPromptTokens": prompt_tokens,
        "estimatedCompletionTokens": completion_tokens,
        "estimatedTotalTokens": total_tokens,
        "model": resolved_model,
        "costUsd": cost["costUsd"] if available else None,
        # ── 可审计明细 ──────────────────────────────────────────────────
        "taskType": task_type,
        "estimateReliable": available,
        "unavailableReason": None if available else counted.reason,
        "completionBasis": completion_basis,
        "tokenCount": detail["tokenCount"],
        "chunks": detail.get("chunks"),
        "pricing": cost["pricing"],
        "costBreakdown": cost["breakdown"] if available else None,
        "providerConfig": provider.describe(),
        "note": ("token 数来自模型自身 tokenizer 的真实计数；本地推理无按量 API 费用。"
                 if available else
                 "token 计数不可用：未返回估算值，也未计算成本。请先确认 Ollama 与模型在线。"),
    }


def usage_from_generation(prompt_eval_count: int | None,
                          eval_count: int | None,
                          model: str) -> dict:
    """把 /api/generate 真实返回的计数转成 /ask 的 tokenUsage（不是估算）。"""
    if prompt_eval_count is None or eval_count is None:
        return {
            "promptTokens": 0, "completionTokens": 0, "totalTokens": 0,
            "costUsd": None, "measured": False,
            "reason": "本次回答未走本地 LLM 生成，无法给出真实 token 计数",
        }
    p, c = int(prompt_eval_count), int(eval_count)
    cost = compute_cost(p, c, model)
    return {
        "promptTokens": p, "completionTokens": c, "totalTokens": p + c,
        "costUsd": cost["costUsd"], "measured": True,
        "method": "ollama./api/generate.prompt_eval_count+eval_count",
        "model": model,
    }


__all__ = ["TASK_TYPES", "estimate", "usage_from_generation"]
