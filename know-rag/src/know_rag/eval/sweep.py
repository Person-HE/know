"""扫参脚本（阶段 4/5，卡 29）：所有对照数字的唯一合法来源。

用法（与 03 手册一致）：
    uv run python -m know_rag.eval.sweep --what route --values vector,bm25,hybrid_rrf
    uv run python -m know_rag.eval.sweep --what rrf_k --values 10,20,40,60,100
    uv run python -m know_rag.eval.sweep --what rerank --values off,llm,cross_encoder
    uv run python -m know_rag.eval.sweep --what answer_threshold --values 0.30:0.90:0.02

route 实验输出 `eval_data/results/hybrid_vs_vector.md`；
rerank 实验输出 `eval_data/results/rerank_tradeoff.md`（精度差值与延迟代价**同表**报，
只报精度不报延迟的对照是自欺）；
answer_threshold 输出 CSV 曲线（误拒率 ↔ 不可答误答率）+ 选点建议。

注意：拒答阈值建在余弦/精排分数上，对 BM25/RRF 分无意义，所以 route 表不报拒答率。
"""

from __future__ import annotations

import argparse
import asyncio
import sys
import time
from pathlib import Path
from typing import Protocol

from know_rag.config import Settings, get_settings
from know_rag.domain.ports import Embedder, Reranker, VectorStore
from know_rag.domain.types import Hit
from know_rag.eval.dataset import GoldEntry, load_gold
from know_rag.eval.runner import EvalSummary, Retriever, run_eval
from know_rag.ingest import store as know_store
from know_rag.retrieval.bm25 import Bm25Index


class Bm25Retriever:
    """把 Bm25Index 包成 runner.Retriever 协议同形。"""

    def __init__(self, index: Bm25Index, *, user_dict: str | None = None) -> None:
        self._idx = index
        self._ud = user_dict

    async def search(self, query: str, kb_id: int, k: int) -> list[Hit]:
        return self._idx.search(query, kb_id, k, user_dict_path=self._ud)


def build_bm25_index(s: Settings, *, user_dict: str | None) -> Bm25Index:
    know = know_store.connect(s.know_db)
    try:
        rows = know.execute(
            "SELECT id, doc_id, kb_id, text FROM document_chunks ORDER BY id"
        ).fetchall()
    finally:
        know.close()
    hits = [
        Hit(chunk_id=str(r[0]), doc_id=str(r[1]), kb_id=int(r[2]), text=str(r[3]),
            score=0.0, source="bm25")
        for r in rows
    ]
    t0 = time.perf_counter()
    idx = Bm25Index().build(hits, user_dict_path=user_dict)
    print(f"[sweep] BM25 索引 {len(hits)} 块，建索引 {time.perf_counter() - t0:.1f}s")
    return idx


class Closable(Protocol):
    """连接的生命周期形状。公开（不带下划线）是因为 cli 的 `vec` 变量要标它——
    标成 object 的话 `vec.close()` 就得挂一条 type: ignore，
    而「谁负责关连接」这件事本来是该由类型说清楚的。"""
    def close(self) -> None: ...


def _open_vector_stack(s: Settings) -> tuple[_Closable, VectorStore, Embedder]:
    """打开向量栈（连接、向量库、嵌入器），返回三元组；调用方负责 close 连接。

    返回类型写的是**端口**（VectorStore / Embedder），不是具体类，也不是 object：
    这两个位置一旦退化成 object，strict 就在「一个端口两个实现」这条
    架构主张恰好失效的地方放行——那正是最不该糊的地方。
    """
    from know_rag.embedding.ollama_embedder import OllamaEmbedder
    from know_rag.store import sqlite_vec as sv

    vec = sv.connect(s.vectors_db)
    sv.ensure_ready(vec, s.embed_dim)
    know = know_store.connect(s.know_db)
    store = sv.SqliteVecStore(vec, know, dim=s.embed_dim)
    embedder = OllamaEmbedder(s)
    return vec, store, embedder


def _build_hybrid(s: Settings, bm25_index: Bm25Index, store: VectorStore,
                  embedder: Embedder, *, user_dict: str | None, rrf_k: int) -> Retriever:
    from know_rag.retrieval.hybrid import HybridRetriever

    return HybridRetriever(
        store=store, embedder=embedder, bm25=bm25_index, rrf_k=rrf_k,
        user_dict_path=user_dict,
    )


def _make_reranker(kind: str, s: Settings) -> Reranker | None:
    """off → None；llm → LLM 降级档；cross_encoder → FlagReranker（需要 torch/GPU）。"""
    from know_rag.retrieval.rerank import CrossEncoderReranker, LlmReranker

    if kind == "off":
        return None
    if kind == "llm":
        from know_rag.llm.ollama_chat import OllamaChatModel

        return LlmReranker(chat=OllamaChatModel(s))
    if kind == "cross_encoder":
        # 走 from_settings：低显存档的小批量与「用完即弃」只在配置里定义一次，
        # 扫参必须跑真机同一档位，否则测出来的延迟不是线上会看到的那个数。
        return CrossEncoderReranker.from_settings(s)
    raise ValueError(f"未知精排档：{kind}")


async def _run_route(
    route: str,
    entries: list[GoldEntry],
    *,
    s: Settings,
    bm25_index: Bm25Index,
    user_dict: str | None,
    rrf_k: int,
    top_k: int,
) -> EvalSummary:
    from know_rag.eval.runner import VectorRetriever

    if route == "bm25":
        return await run_eval(entries, retriever=Bm25Retriever(bm25_index, user_dict=user_dict),
                              top_k=top_k)
    vec, store, embedder = _open_vector_stack(s)
    try:
        if route == "vector":
            retriever: Retriever = VectorRetriever(store=store, embedder=embedder, settings=s)
        elif route == "hybrid_rrf":
            retriever = _build_hybrid(s, bm25_index, store, embedder,
                                      user_dict=user_dict, rrf_k=rrf_k)
        else:
            raise ValueError(f"未知 route：{route}")
        return await run_eval(entries, retriever=retriever, top_k=top_k)
    finally:
        vec.close()


async def _run_rerank_tier(
    tier: str,
    entries: list[GoldEntry],
    *,
    s: Settings,
    bm25_index: Bm25Index,
    user_dict: str | None,
    top_k: int,
) -> EvalSummary:
    """精排档对照：off = 纯混合（RRF 名次序）；llm / cross_encoder = 两段检索。

    候选池口径固定：第一段混合召回取 recall_depth=50，精排后截 top_k——
    池子深度不同的话「精排的增益」会混进「召回深度的增益」，对照就废了。
    """
    from know_rag.retrieval.hybrid import RECALL_DEPTH
    from know_rag.retrieval.rerank import TwoStageRetriever

    vec, store, embedder = _open_vector_stack(s)
    try:
        hybrid: Retriever = _build_hybrid(s, bm25_index, store, embedder,
                                          user_dict=user_dict, rrf_k=60)
        reranker = _make_reranker(tier, s)
        retriever: Retriever = (
            TwoStageRetriever(base=hybrid, reranker=reranker, top_k1=RECALL_DEPTH)
            if reranker is not None
            else hybrid
        )
        return await run_eval(entries, retriever=retriever, top_k=top_k)
    finally:
        vec.close()


def render_rerank_report(
    results: dict[str, EvalSummary],
    *,
    gold_path: str,
    top_k: int,
) -> tuple[str, list[tuple[bool, str]]]:
    lines: list[str] = [
        "# 精排代价对照 · 阶段 5（两段检索：召回 50 → 精排 → 截 top-k）",
        "",
        f"- gold：{gold_path}（含未核对草稿——指标只能自比，不能对外引用）",
        f"- top_k={top_k}；精排分数口径：sigmoid(0,1)（cross_encoder）/ 0-10÷10（llm），"
        "与 off 档的 RRF 分**不可互比**，互比的只有排序质量（recall/MRR/nDCG）与延迟。",
        "- off 档的拒答率无意义（RRF 分不可比阈值），不进本表。",
        "",
        "## 总指标（answerable 子集）",
        "",
        "| 档 | recall@5 | recall@10 | MRR | nDCG@10 | p50 延迟ms | p95 延迟ms |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    for tier, s in results.items():
        lat = s.latency
        lines.append(
            f"| {tier} | {s.recall5:.1%} | {s.recall10:.1%} | {s.mrr:.4f} | {s.ndcg10:.4f} "
            f"| {lat.get('p50', float('nan')):.1f} | {lat.get('p95', float('nan')):.1f} |"
        )
    gates: list[tuple[bool, str]] = []
    off = results.get("off")
    ce = results.get("cross_encoder")
    if off and ce:
        lines += [
            "",
            "## off → cross_encoder 差值（精度与延迟**必须一起看**）",
            "",
            f"- nDCG@10：{ce.ndcg10 - off.ndcg10:+.4f}（MRR {ce.mrr - off.mrr:+.4f}、"
            f"recall@5 {ce.recall5 - off.recall5:+.1%}）",
            f"- 延迟代价：p50 {ce.latency.get('p50', 0) - off.latency.get('p50', 0):+.1f}ms、"
            f"p95 {ce.latency.get('p95', 0) - off.latency.get('p95', 0):+.1f}ms",
            f"- 摊到每条候选（池 50）："
            f"{(ce.latency.get('p50', 0) - off.latency.get('p50', 0)) / 50:+.2f}ms/条",
        ]
    return "\n".join(lines) + "\n", gates


def _parse_threshold_range(spec: str) -> list[float]:
    """0.30:0.90:0.02 → [0.30, 0.32, …, 0.90]。步进累加后 round，避免浮点尾差。"""
    start, end, step = (float(x) for x in spec.split(":"))
    if step <= 0 or end < start:
        raise ValueError(f"阈值区间不合法：{spec}")
    vals: list[float] = []
    t = start
    while t <= end + 1e-9:
        vals.append(round(t, 4))
        t += step
    return vals


def render_threshold_report(
    rows_top1: list[tuple[str, bool, float]],
    thresholds: list[float],
    *,
    gold_path: str,
    route: str,
) -> tuple[str, str, list[tuple[bool, str]]]:
    """幻觉↔误拒曲线。rows_top1 = (qid, is_answerable, top1_score)。

    幻觉代理：不可答题 top1 ≥ t（低于阈值的才拒，够高就会拿去答）；
    误拒：可答题 top1 < t。两者随 t 反向走，曲线的 U 型底就是候选点。
    """
    ans = [(q, s) for q, a, s in rows_top1 if a]
    unans = [(q, s) for q, a, s in rows_top1 if not a]
    csv_lines = [
        "threshold,false_refusal_rate,unans_answered_rate,false_refusal_n,unans_answered_n"
    ]
    best: tuple[float, float] | None = None  # (cost, t)，cost = 误拒 + 误答（等权，见报表注）
    for t in thresholds:
        fr = sum(1 for _, s in ans if s < t)
        ua = sum(1 for _, s in unans if s >= t)
        fr_r = fr / len(ans) if ans else float("nan")
        ua_r = ua / len(unans) if unans else float("nan")
        csv_lines.append(f"{t},{fr_r:.4f},{ua_r:.4f},{fr},{ua}")
        if ans and unans:
            cost = fr_r + ua_r
            if best is None or cost < best[0]:
                best = (cost, t)
    csv_text = "\n".join(csv_lines) + "\n"
    gates: list[tuple[bool, str]] = []
    lines = [
        "# 拒答阈值标定 · 阶段 5",
        "",
        f"- gold：{gold_path}（含未核对草稿）；route={route}（阈值语义只在该路分数上成立）",
        f"- 可答 {len(ans)} 题 / 不可答 {len(unans)} 题",
        "- 幻觉代理：不可答题 top1≥t（检索侧根本不知道题不可答，分数够高就会被拿去答——"
        "这正是这条曲线存在的理由）。",
        "- 建议点 = 误拒率 + 误答率 最小的 t（两者等权是**无依据的缺省**，"
        "真实权重该由他的风险偏好定：宁可多拒还是宁可错答）。",
        "",
        "| 阈值 | 误拒率(可答) | 误答率(不可答) | 误拒 n | 误答 n |",
        "| --- | --- | --- | --- | --- |",
    ]
    for t in thresholds:
        fr = sum(1 for _, s in ans if s < t)
        ua = sum(1 for _, s in unans if s >= t)
        fr_r = fr / len(ans) if ans else float("nan")
        ua_r = ua / len(unans) if unans else float("nan")
        mark = " ←建议" if best and t == best[1] else ""
        lines.append(f"| {t:.2f} | {fr_r:.1%} | {ua_r:.1%} | {fr} | {ua}{mark} |")
    if best:
        lines += [
            "",
            f"等权建议 t={best[1]:.2f}（代价 {best[0]:.2f}）。"
            "**这只是缺省建议**：终选阈值与权重依据按 03 手册归本人，"
            "选点理由要落在 results/rerank_tradeoff.md 里。",
        ]
    return "\n".join(lines) + "\n", csv_text, gates


def error_rate_is_fatal(summary: EvalSummary, *, limit: float = 0.1) -> bool:
    """环境性失败熔断：错误率超 limit 时这张报表作废，不该当指标写盘。

    实测依据：Ollama 在 sweep 中途死过一次（ConnectError 刷屏），整档全错题
    照样出了报表——「观测不是考试」的前提是观测对象跑通了，环境塌了必须响。
    错误数从 rows 现算（唯一真相），不读 summary.errors——那个字段是
    _aggregate 赋的，绕过聚合直接构造时会是 0，判据不能依赖装配顺序。
    """
    total = len(summary.rows)
    if total == 0:
        return False
    errors = sum(1 for r in summary.rows if r.error is not None)
    return errors / total > limit


def render_route_report(
    results: dict[str, EvalSummary],
    *,
    labels: dict[str, str],
    gold_path: str,
    threshold_note: str = "",
) -> tuple[str, list[tuple[bool, str]]]:
    lines: list[str] = [
        "# 混合检索对照 · 阶段 4（BM25 + RRF vs 纯向量）",
        "",
        f"- gold：{gold_path}（含未核对草稿——指标只能自比，不能对外引用）",
        "- 分数口径：RRF 只吃名次不吃分数（k=60 缺省，扫参见下方）。",
        threshold_note,
        "",
        "## 总指标（answerable 子集）",
        "",
        "| 路 | recall@5 | recall@10 | MRR | nDCG@10 | p50 延迟ms |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for route, s in results.items():
        lat = s.latency.get("p50", float("nan"))
        lines.append(
            f"| {labels[route]} | {s.recall5:.1%} | {s.recall10:.1%} "
            f"| {s.mrr:.4f} | {s.ndcg10:.4f} | {lat:.1f} |"
        )
    gates: list[tuple[bool, str]] = []
    vec = results.get("vector")
    hyb = results.get("hybrid_rrf")
    if vec and hyb:
        diff = hyb.recall5 - vec.recall5
        gates.append(
            (diff >= 0.05, f"recall@5 差值 {diff:+.1%}（gate：≥+5pp；不足时如实报负结果）")
        )
        gates.append(
            (hyb.recall10 >= vec.recall10,
             f"recall@10 不低于纯向量（{hyb.recall10:.1%} vs {vec.recall10:.1%}）")
        )

    lines += ["", "## 按题型拆分（recall@5 / recall@10）", "",
              "| 路 | 题型 | n | recall@5 | recall@10 |",
              "| --- | --- | --- | --- | --- |"]
    for route, s in results.items():
        for qt, m in sorted(s.by_qtype.items()):
            lines.append(
                f"| {labels[route]} | {qt} | {int(m['n'])} "
                f"| {m['recall@5']:.1%} | {m['recall@10']:.1%} |"
            )

    if gates:
        lines += ["", "## gate", ""]
        for ok, detail in gates:
            lines.append(f"- [{'x' if ok else '!'}] {'通过' if ok else '未通过'}｜{detail}")
    return "\n".join(lines) + "\n", gates


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="know-rag.eval.sweep")
    ap.add_argument("--what", choices=["route", "rrf_k", "rerank", "answer_threshold"],
                    required=True)
    ap.add_argument(
        "--values",
        required=True,
        help="逗号分隔：route 用 vector,bm25,hybrid_rrf；rrf_k 用数字；"
        "rerank 用 off,llm,cross_encoder；answer_threshold 用 起:止:步长",
    )
    ap.add_argument("--gold", default=str(get_settings().gold_path))
    ap.add_argument("--top-k", type=int, default=10)
    # answer_threshold 专用：阈值语义只在某一路分数上成立，缺省向量路（余弦）
    ap.add_argument("--route", default="vector", choices=["vector", "hybrid_ce"])
    ap.add_argument("--report", default=None)
    args = ap.parse_args(argv)

    s = get_settings()
    gold_path = Path(args.gold)
    entries = load_gold(gold_path)
    user_dict = str(s.bm25_user_dict) if s.bm25_user_dict.exists() else None
    if user_dict is None:
        print("[sweep] 无 user dict（data/user_dict.txt 不存在）——BM25 可能被领域词切碎拖累")
    bm25_index = build_bm25_index(s, user_dict=user_dict)

    async def go() -> tuple[dict[str, EvalSummary], list[tuple[bool, str]], str, str]:
        results: dict[str, EvalSummary] = {}
        gates: list[tuple[bool, str]] = []
        csv_text = ""
        if args.what == "route":
            for route in args.values.split(","):
                route = route.strip()
                print(f"[sweep] 跑 route={route} …", flush=True)
                results[route] = await _run_route(
                    route, entries, s=s, bm25_index=bm25_index,
                    user_dict=user_dict, rrf_k=60, top_k=args.top_k,
                )
            labels = {"vector": "纯向量", "bm25": "纯 BM25", "hybrid_rrf": "混合 RRF"}
            report, gates = render_route_report(results, labels=labels, gold_path=str(gold_path))
        elif args.what == "rerank":
            for tier in args.values.split(","):
                tier = tier.strip()
                if tier == "cross_encoder":
                    print("[sweep] cross_encoder：首次会下载 bge-reranker-v2-m3 "
                          "（HF_ENDPOINT 需指向镜像）…", flush=True)
                print(f"[sweep] 跑 rerank={tier} …", flush=True)
                results[tier] = await _run_rerank_tier(
                    tier, entries, s=s, bm25_index=bm25_index,
                    user_dict=user_dict, top_k=args.top_k,
                )
            report, gates = render_rerank_report(
                results, gold_path=str(gold_path), top_k=args.top_k
            )
        elif args.what == "answer_threshold":
            thresholds = _parse_threshold_range(args.values)
            vec, store, embedder = _open_vector_stack(s)
            try:
                if args.route == "hybrid_ce":
                    from know_rag.retrieval.hybrid import RECALL_DEPTH
                    from know_rag.retrieval.rerank import TwoStageRetriever

                    hybrid = _build_hybrid(s, bm25_index, store, embedder,
                                           user_dict=user_dict, rrf_k=60)
                    reranker = _make_reranker("cross_encoder", s)
                    assert reranker is not None  # 上一行字面量保证
                    retriever: Retriever = TwoStageRetriever(
                        base=hybrid, reranker=reranker, top_k1=RECALL_DEPTH
                    )
                else:
                    from know_rag.eval.runner import VectorRetriever

                    retriever = VectorRetriever(store=store, embedder=embedder, settings=s)
                summary = await run_eval(
                    entries, retriever=retriever,
                    top_k=args.top_k, threshold=0.0,  # 曲线扫描不需要跑批时判拒
                )
            finally:
                vec.close()
            rows_top1 = [
                (r.entry.qid, r.entry.expected_answerable, r.top1_score)
                for r in summary.rows
                if r.error is None
            ]
            report, csv_text, gates = render_threshold_report(
                rows_top1, thresholds, gold_path=str(gold_path), route=args.route
            )
        else:
            ks = [int(v) for v in args.values.split(",")]
            lines = [
                "# RRF k 扫参 · 阶段 4",
                "",
                f"- gold：{gold_path}；固定 route=hybrid_rrf，只扫 k",
                "",
                "| k | recall@5 | recall@10 | MRR | nDCG@10 |",
                "| --- | --- | --- | --- | --- |",
            ]
            for k in ks:
                print(f"[sweep] 跑 rrf_k={k} …", flush=True)
                r = await _run_route(
                    "hybrid_rrf", entries, s=s, bm25_index=bm25_index,
                    user_dict=user_dict, rrf_k=k, top_k=args.top_k,
                )
                results[str(k)] = r
                lines.append(
                    f"| {k} | {r.recall5:.1%} | {r.recall10:.1%} "
                    f"| {r.mrr:.4f} | {r.ndcg10:.4f} |"
                )
            best = max(results.items(), key=lambda kv: kv[1].ndcg10)
            lines += [
                "",
                f"本数据集最优 k={best[0]}（nDCG@10={best[1].ndcg10:.4f}）；"
                "与原论文 60 的偏差如实记录，换数据集要重扫。",
            ]
            report = "\n".join(lines) + "\n"
        return results, gates, report, csv_text

    _results, gates, report, csv_text = asyncio.run(go())
    # 环境失败熔断：全错题的报表不是「难看的指标」，是没测成——必须响，不落盘
    bad = [name for name, r in _results.items() if error_rate_is_fatal(r)]
    if bad:
        print(
            f"[sweep] 熔断：{'、'.join(bad)} 档错误率>10%——先修环境（Ollama 是否在跑、"
            "显存是否被抢）再重跑；本报表不写盘。",
            file=sys.stderr,
        )
        return 2
    default = {
        "route": "hybrid_vs_vector.md",
        "rrf_k": "rrf_k_sweep.md",
        "rerank": "rerank_tradeoff.md",
        "answer_threshold": "answer_threshold_curve.md",
    }[args.what]
    out = Path(args.report or (s.results_dir / default))
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(report, encoding="utf-8")
    print(f"[sweep] 报表：{out.resolve()}")
    if csv_text:
        csv_out = out.with_suffix(".csv")
        csv_out.write_text(csv_text, encoding="utf-8")
        print(f"[sweep] 曲线 CSV：{csv_out.resolve()}")
    for ok, detail in gates:
        print(f"[{'x' if ok else '!'}] {'通过' if ok else '未通过'}｜{detail}")
    # 扫参是观测不是考试：gate 差多少都照实出报表，exit 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
