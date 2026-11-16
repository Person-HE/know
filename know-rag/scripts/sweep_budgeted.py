"""带让口的扫参跑法（阶段 5 真机数字收尾）。

和 `know_rag.eval.sweep` 的关系：那个模块的算法与报表函数一个都不改，这里只换
**调度方式**——它是一次性连续压满整档（llm 档实测 50 分钟不间断），本机 8G 卡上
这会让整机卡住；这里改成「干满 --busy-s 就收手 → 卸掉 Ollama 模型 + reranker →
休息 --rest-s → 下一片」，显存每个片区之间归零，峰值占用被切成可控的小段。

三条纪律：
1. **逐题落盘**。每跑完一题就往 ckpt 追加一行并 flush，所以 Ctrl+C、进程被杀、
   机器休眠都不是白跑——重启后从未完成的题接着跑。这条顺带就是阶段 8 gate 5
   「断点续传」的真机证据（不用另造场景）。
2. **让卡先看显存**。每道题开跑前查一次空闲显存，低于 --min-free-mib 就地收片，
   等下一轮。他随时可能有别的模型任务上来，我不抢。
3. **合并报表走原口径**。最后把 ckpt 行喂回 `runner._aggregate` 与
   `sweep.render_*_report`，熔断判据（错误率>10% 不写盘）照旧执行——分片跑
   不能改变数字口径，否则两份报表不可比。

用法（rerank 三档；answer_threshold 同理，见 --what）：
    uv run python scripts/sweep_budgeted.py --what rerank --tiers off,llm,cross_encoder \\
        --gold eval_data/gold.draft.jsonl --busy-s 120 --rest-s 90
一片约 2 分钟占卡 + 90 秒让口；跑完自动写 rerank_tradeoff.md。
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import subprocess  # noqa: S603  # nvidia-smi 固定路径，无用户输入拼接
import sys
import time
from pathlib import Path
from typing import Any

# 必须在 torch/FlagEmbedding 被引进来之前设好：本机 HF 主站不通，
# 不设离线的话每次前向都要先等一遍 WinError 10060 超时（实测每张候选都卡）。
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")

from know_rag.config import Settings, get_settings  # noqa: E402
from know_rag.eval.dataset import GoldEntry, load_gold  # noqa: E402
from know_rag.eval.runner import QueryEvalRow, _aggregate, run_eval  # noqa: E402
from know_rag.eval.sweep import (  # noqa: E402
    _make_reranker,
    _open_vector_stack,
    _parse_threshold_range,
    build_bm25_index,
    error_rate_is_fatal,
    render_rerank_report,
    render_threshold_report,
)

_ROW_KEYS = (
    "qid", "retrieved", "top1_score", "refused", "error",
    "recall5", "recall10", "mrr", "ndcg10", "total_ms",
)


def free_mib() -> int:
    """空闲显存 MiB。查不到就返回一个足够大的值——闸门失效好过误判成「卡被占满」。"""
    try:
        res = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.total,memory.used",
             "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=5, check=True,
        )
        total, used = (int(x.strip()) for x in res.stdout.strip().splitlines()[0].split(","))
        return total - used
    except Exception:  # noqa: BLE001  # 无卡/驱动/超时都按「放行」处理
        return 10**9


def unload_ollama(s: Settings) -> None:
    """把驻留的嵌入/生成模型从显存里请出去（/api/ps 里有的才请）。"""
    import httpx

    try:
        listed = httpx.get(f"{s.ollama_base_url}/api/ps", timeout=5.0).json().get("models", [])
    except Exception:  # noqa: BLE001  # Ollama 没起就不用请
        return
    loaded = {str(m.get("name", "")) for m in listed}
    for model in (s.embed_model, s.chat_model):
        # /api/ps 里的名字带 tag（qwen2.5:7b），必须原样回传给 keep_alive=0 才请得动
        if model and model in loaded:
            try:
                httpx.post(
                    f"{s.ollama_base_url}/api/generate",
                    json={"model": model, "keep_alive": 0},
                    timeout=15.0,
                )
            except Exception:  # noqa: BLE001
                pass


def ckpt_path(results_dir: Path, what: str, tier: str) -> Path:
    return results_dir / "ckpt" / f"{what}__{tier}.jsonl"


def load_done(ckpt: Path) -> dict[str, dict[str, Any]]:
    """已跑完的题：qid → 行数据。重复 qid 以最后一条为准（重跑覆盖坏行）。"""
    done: dict[str, dict[str, Any]] = {}
    if not ckpt.exists():
        return done
    for line in ckpt.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except ValueError:
            continue
        if isinstance(obj, dict) and isinstance(obj.get("qid"), str):
            done[obj["qid"]] = obj
    return done


def append_row(ckpt: Path, row: QueryEvalRow) -> None:
    ckpt.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "qid": row.entry.qid,
        "retrieved": row.retrieved,
        "top1_score": row.top1_score,
        "refused": row.refused,
        "error": row.error,
        "recall5": row.recall5,
        "recall10": row.recall10,
        "mrr": row.mrr,
        "ndcg10": row.ndcg10,
        "total_ms": row.total_ms,
    }
    with ckpt.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(payload, ensure_ascii=False) + "\n")
        fh.flush()
        os.fsync(fh.fileno())


def rebuild(entries: list[GoldEntry], done: dict[str, dict[str, Any]]) -> list[QueryEvalRow]:
    """ckpt 行还原成 QueryEvalRow，顺序按 qid——聚合口径与整档跑完全同。"""
    rows: list[QueryEvalRow] = []
    by_qid = {e.qid: e for e in entries}
    for qid, obj in done.items():
        entry = by_qid.get(qid)
        if entry is None:
            continue  # gold 换过文件：旧行不属于本轮，丢掉而不是混进指标
        rows.append(
            QueryEvalRow(
                entry=entry,
                retrieved=[str(x) for x in obj.get("retrieved", [])],
                top1_score=float(obj.get("top1_score", 0.0)),
                refused=bool(obj.get("refused", False)),
                error=obj.get("error"),
                recall5=float(obj.get("recall5", float("nan"))),
                recall10=float(obj.get("recall10", float("nan"))),
                mrr=float(obj.get("mrr", float("nan"))),
                ndcg10=float(obj.get("ndcg10", float("nan"))),
                total_ms=float(obj.get("total_ms", 0.0)),
            )
        )
    rows.sort(key=lambda r: r.entry.qid)
    return rows


async def run_chunk(tier: str, todo: list[GoldEntry], *, s: Settings,
                    bm25_index: Any, user_dict: str | None, top_k: int,
                    busy_s: float, min_free_mib: int, ckpt: Path) -> int:
    """跑一片：最多 busy_s 秒连续占用，或空闲显存跌破闸门就收。返回处理条数。"""
    from know_rag.retrieval.hybrid import RECALL_DEPTH

    # 片头先判一次：显存不够就一题都不开跑。加载模型本身就要吃显存，
    # 「先加载再判」等于在别人已经占着的时候再去抢，正是这一层要避免的动作。
    if not gpu_budget.has_headroom(s):
        print(f"[budget] 片头判据不过：空闲 {free_mib()}MiB < {min_free_mib}MiB，本片不开工",
              flush=True)
        return 0

    vec, store, embedder = _open_vector_stack(s)
    reranker = None
    n = 0
    try:
        if tier == "off":
            from know_rag.eval.sweep import _build_hybrid

            retriever: Any = _build_hybrid(
                s, bm25_index, store, embedder, user_dict=user_dict, rrf_k=60
            )
            threshold = 0.62
        elif tier == "vector":
            from know_rag.eval.runner import VectorRetriever

            retriever = VectorRetriever(store=store, embedder=embedder, settings=s)
            # 阈值曲线要的是一手的 top1 分数，跑批时不许先判拒
            threshold = 0.0
        else:
            from know_rag.retrieval.rerank import TwoStageRetriever

            hybrid = _build_hybrid_retriever(s, bm25_index, store, embedder, user_dict=user_dict)
            reranker = _make_reranker(tier, s)
            assert reranker is not None  # 字面量档保证
            retriever = TwoStageRetriever(base=hybrid, reranker=reranker, top_k1=RECALL_DEPTH)
            threshold = 0.62

        t0 = time.perf_counter()
        for e in todo:
            if n and time.perf_counter() - t0 >= busy_s:
                break
            if free_mib() < min_free_mib:
                print(f"[budget] 空闲显存低于 {min_free_mib}MiB，本片就此收手让卡", flush=True)
                break
            summary = await run_eval([e], retriever=retriever, top_k=top_k, threshold=threshold)
            append_row(ckpt, summary.rows[0])
            n += 1
            r = summary.rows[0]
            print(
                f"[budget] {tier} {e.qid} {r.total_ms:.0f}ms "
                f"{'ERR ' + str(r.error)[:60] if r.error else f'top1={r.top1_score:.3f}'}"
                f"｜本片第 {n} 题",
                flush=True,
            )
    finally:
        if reranker is not None:
            await reranker.unload()
        vec.close()
    return n


def _build_hybrid_retriever(s: Settings, bm25_index: Any, store: Any, embedder: Any,
                            *, user_dict: str | None) -> Any:
    from know_rag.eval.sweep import _build_hybrid

    return _build_hybrid(s, bm25_index, store, embedder, user_dict=user_dict, rrf_k=60)


def finalize(what: str, tiers: list[str], entries: list[GoldEntry], *, s: Settings,
             top_k: int, gold_path: Path, report_path: Path,
             thresholds: list[float], route: str) -> int:
    results: dict[str, Any] = {}
    for tier in tiers:
        done = load_done(ckpt_path(s.results_dir, what, tier))
        rows = rebuild(entries, done)
        results[tier] = _aggregate(rows, top_k=top_k, threshold=0.62)
    bad = [name for name, r in results.items() if error_rate_is_fatal(r)]
    if bad:
        print(
            f"[budget] 熔断：{'、'.join(bad)} 档错误率>10%——报表不写盘。"
            f"先看 ckpt 里的 error 行（多为 Ollama 掉线/让卡窗口），删掉坏行重跑那几题。",
            file=sys.stderr,
        )
        return 2
    if what == "rerank":
        report, gates = render_rerank_report(results, gold_path=str(gold_path), top_k=top_k)
        csv_text = ""
    else:
        vec_rows = [
            (r.entry.qid, r.entry.expected_answerable, r.top1_score)
            for r in results[tiers[0]].rows
            if r.error is None
        ]
        report, csv_text, gates = render_threshold_report(
            vec_rows, thresholds, gold_path=str(gold_path), route=route
        )
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(report, encoding="utf-8")
    print(f"[budget] 报表：{report_path.resolve()}")
    if csv_text:
        csv_out = report_path.with_suffix(".csv")
        csv_out.write_text(csv_text, encoding="utf-8")
        print(f"[budget] 曲线 CSV：{csv_out.resolve()}")
    for ok, detail in gates:
        print(f"[{'x' if ok else '!'}] {'通过' if ok else '未通过'}｜{detail}")
    for tier, r in results.items():
        p50 = r.latency.get("p50", float("nan"))
        p95 = r.latency.get("p95", float("nan"))
        print(
            f"[budget] {tier}：n={len(r.rows)} 错误={r.errors} recall@5={r.recall5:.1%} "
            f"MRR={r.mrr:.4f} nDCG@10={r.ndcg10:.4f} p50={p50:.0f}ms p95={p95:.0f}ms"
        )
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="sweep_budgeted")
    ap.add_argument("--what", choices=["rerank", "answer_threshold"], required=True)
    ap.add_argument("--tiers", default="off,llm,cross_encoder")
    ap.add_argument("--gold", default=str(get_settings().gold_path))
    ap.add_argument("--top-k", type=int, default=10)
    ap.add_argument("--values", default="0.30:0.90:0.02", help="answer_threshold 的阈值区间")
    ap.add_argument("--route", default="vector", choices=["vector", "hybrid_ce"])
    ap.add_argument("--busy-s", type=float, default=120.0, help="单片最长连续占卡秒数")
    ap.add_argument("--rest-s", type=float, default=90.0, help="片间让口秒数")
    ap.add_argument("--min-free-mib", type=int, default=1000)
    ap.add_argument("--max-chunks", type=int, default=0, help="0 = 跑到完")
    ap.add_argument("--report", default=None)
    args = ap.parse_args(argv)

    s = get_settings()
    gold_path = Path(args.gold)
    entries = load_gold(gold_path)
    tiers = ["vector"] if args.what == "answer_threshold" else [
        t.strip() for t in args.tiers.split(",") if t.strip()
    ]
    user_dict = str(s.bm25_user_dict) if s.bm25_user_dict.exists() else None
    bm25_index = build_bm25_index(s, user_dict=user_dict)

    default_report = {
        "rerank": "rerank_tradeoff.md",
        "answer_threshold": "answer_threshold_curve.md",
    }[args.what]
    report_path = Path(args.report or (s.results_dir / default_report))

    chunks = 0
    while True:
        picked: tuple[str, list[GoldEntry]] | None = None
        for tier in tiers:
            done = load_done(ckpt_path(s.results_dir, args.what, tier))
            todo = [e for e in entries if e.qid not in done]
            if todo:
                picked = (tier, todo)
                break
        if picked is None:
            break
        tier, todo = picked
        print(
            f"[budget] 片 {chunks + 1}：tier={tier} 待跑 {len(todo)} 题"
            f"（已完 {len(entries) - len(todo)}/{len(entries)}）｜空闲显存 {free_mib()}MiB",
            flush=True,
        )
        n = asyncio.run(
            run_chunk(tier, todo, s=s, bm25_index=bm25_index, user_dict=user_dict,
                      top_k=args.top_k, busy_s=args.busy_s,
                      min_free_mib=args.min_free_mib,
                      ckpt=ckpt_path(s.results_dir, args.what, tier))
        )
        unload_ollama(s)
        chunks += 1
        if n == 0:
            print(f"[budget] 本片一题没跑出去（多半在等卡），"
                  f"{args.rest_s:.0f}s 后再试。", flush=True)
        if args.max_chunks and chunks >= args.max_chunks:
            print(f"[budget] 已到 --max-chunks，先让卡。续跑同一条命令即可（进度在 ckpt 里）。")
            return 0
        remaining = sum(
            1 for t in tiers
            for e in entries if e.qid not in load_done(ckpt_path(s.results_dir, args.what, t))
        )
        if remaining:
            print(f"[budget] 让口 {args.rest_s:.0f}s（剩余 {remaining} 题）", flush=True)
            time.sleep(args.rest_s)

    return finalize(
        args.what, tiers, entries, s=s, top_k=args.top_k, gold_path=gold_path,
        report_path=report_path,
        thresholds=_parse_threshold_range(args.values), route=args.route,
    )


if __name__ == "__main__":
    sys.exit(main())
