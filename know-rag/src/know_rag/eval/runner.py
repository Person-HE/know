"""跑批：同一份 gold 上按当前配置跑检索，算出全部指标（阶段 3）。

设计约束：只依赖端口（Embedder / VectorStore），不依赖具体实现——这样测试用
Fake 跑，阶段 4 的混合检索用同一份 gold 复跑，扫参（卡 29）也是换配置不换代码。

拒答口径（阶段 3 的诚实版本）：生成链路还没接，这里的「拒答」是**检索侧闸门的
代理**——top1 分数低于阈值就判这题会被拒。阈值 0.62 沿用文档口径，真正的标定
在阶段 5（幻觉率↔误拒率权衡曲线），所以报表里这一栏必须带「临时口径」的标注。
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from typing import Protocol

from know_rag.config import Settings
from know_rag.domain.ports import Embedder, VectorStore
from know_rag.domain.types import Hit
from know_rag.eval.dataset import GoldEntry
from know_rag.eval.metrics import (
    false_refusal_rate,
    mrr,
    ndcg_at_k,
    recall_at_k,
    refusal_rate,
)

# token 估算因子：中文语料 1 token ≈ 1.5 字符（qwen 系 tokenizer 的粗中值）。
# 这是**估算**，阶段 6 接上下文预算时用真实 usage 事后校准并落日志（06 矩阵的测试 ⑤）。
CHARS_PER_TOKEN_ESTIMATE = 1.5


class Retriever(Protocol):
    """runner 只需要这一件事：query → 按 (分数降序, chunk_id) 排好的命中。"""

    async def search(self, query: str, kb_id: int, k: int) -> list[Hit]: ...


@dataclass
class QueryEvalRow:
    entry: GoldEntry
    retrieved: list[str] = field(default_factory=list)  # chunk_id，按名次
    top1_score: float = 0.0
    refused: bool = False
    error: str | None = None
    # 指标逐题落行：报表按题型聚合时直接筛，不用回头重算
    recall5: float = float("nan")
    recall10: float = float("nan")
    mrr: float = float("nan")
    ndcg10: float = float("nan")
    embed_ms: float = 0.0
    search_ms: float = 0.0
    total_ms: float = 0.0


@dataclass
class EvalSummary:
    rows: list[QueryEvalRow]
    top_k: int
    threshold: float
    recall5: float = float("nan")
    recall10: float = float("nan")
    mrr: float = float("nan")
    ndcg10: float = float("nan")
    refusal: float = float("nan")
    false_refusal: float = float("nan")
    latency: dict[str, float] = field(default_factory=dict)  # avg/p50/p95/max
    avg_context_chars: float = 0.0
    avg_context_tokens_est: float = 0.0
    by_qtype: dict[str, dict[str, float]] = field(default_factory=dict)
    errors: int = 0


def mean_or_nan(values: list[float]) -> float:
    """nan 是「无 gold 被跳过」的信号，聚合时跳过；全跳过则均值也是 nan（诚实）。"""
    valid = [v for v in values if v == v]  # nan != nan
    return sum(valid) / len(valid) if valid else float("nan")


class VectorRetriever:
    """把 retrieval.vector_recall 包成 runner 需要的形状。"""

    def __init__(
        self, *, store: VectorStore, embedder: Embedder, settings: Settings
    ) -> None:
        from know_rag.retrieval.vector import vector_recall

        self._recall = vector_recall
        self._store = store
        self._embedder = embedder
        self._settings = settings

    async def search(self, query: str, kb_id: int, k: int) -> list[Hit]:
        result = await self._recall(
            query,
            kb_id,
            store=self._store,
            embedder=self._embedder,
            k=k,
            settings=self._settings,
        )
        return result.hits


async def run_eval(
    entries: list[GoldEntry],
    *,
    retriever: Retriever,
    top_k: int = 10,
    threshold: float = 0.62,
) -> EvalSummary:
    """逐题跑检索并算指标。单题失败不中断全局（记 error 行，最后汇总报数）——
    与 probe 同一纪律：评测跑一半挂掉不该把已经花掉的嵌入时间全部作废。
    """
    rows: list[QueryEvalRow] = []
    # recall@10 是固定口径，检索深度不许跟着 top_k 参数缩水——top_k=5 时仍然要取满 10
    fetch_k = max(top_k, 10)
    for e in entries:
        row = QueryEvalRow(entry=e)
        t0 = time.perf_counter()
        try:
            hits = await retriever.search(e.question, e.kb_id, fetch_k)
            row.retrieved = [h.chunk_id for h in hits]
            row.top1_score = hits[0].score if hits else 0.0
            row.refused = (not hits) or row.top1_score < threshold
            relevant = set(e.relevant_chunk_ids)
            rel_map = e.relevance_map
            row.recall5 = recall_at_k(row.retrieved, relevant, 5)
            row.recall10 = recall_at_k(row.retrieved, relevant, 10)
            row.mrr = mrr(row.retrieved, relevant)
            row.ndcg10 = ndcg_at_k(row.retrieved, rel_map, 10)
        except Exception as exc:  # 单题失败落行继续，见 docstring
            row.error = f"{type(exc).__name__}: {exc}"
        row.total_ms = (time.perf_counter() - t0) * 1000
        rows.append(row)
    return _aggregate(rows, top_k=top_k, threshold=threshold)


def _aggregate(rows: list[QueryEvalRow], *, top_k: int, threshold: float) -> EvalSummary:
    ok = [r for r in rows if r.error is None]
    answerable = [r for r in ok if r.entry.expected_answerable]
    summary = EvalSummary(rows=rows, top_k=top_k, threshold=threshold)
    summary.errors = len(rows) - len(ok)
    summary.recall5 = mean_or_nan([r.recall5 for r in answerable])
    summary.recall10 = mean_or_nan([r.recall10 for r in answerable])
    summary.mrr = mean_or_nan([r.mrr for r in answerable])
    summary.ndcg10 = mean_or_nan([r.ndcg10 for r in answerable])
    summary.refusal = refusal_rate([r.refused for r in ok])
    summary.false_refusal = false_refusal_rate(
        [r.refused for r in ok], [r.entry.expected_answerable for r in ok]
    )
    lat = sorted(r.total_ms for r in ok)
    if lat:
        n = len(lat)
        summary.latency = {
            "avg": sum(lat) / n,
            "p50": lat[max(0, math.ceil(0.50 * n)) - 1],
            "p95": lat[max(0, math.ceil(0.95 * n)) - 1],
            "max": lat[-1],
        }
    # 平均输入体量：top_k 全塞进去的口径（阶段 6 预算装配后另算一栏）
    # 这里没有 chunk 文本，字符数由报表层从 know.db 回填——runner 只报分数口径。
    by_type: dict[str, list[QueryEvalRow]] = {}
    for r in answerable:
        by_type.setdefault(r.entry.qtype, []).append(r)
    for qt, rs in sorted(by_type.items()):
        summary.by_qtype[qt] = {
            "n": float(len(rs)),
            "recall@5": mean_or_nan([r.recall5 for r in rs]),
            "recall@10": mean_or_nan([r.recall10 for r in rs]),
            "mrr": mean_or_nan([r.mrr for r in rs]),
            "ndcg@10": mean_or_nan([r.ndcg10 for r in rs]),
        }
    return summary
