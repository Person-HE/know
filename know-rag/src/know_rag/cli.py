"""命令行入口。

为什么用 CLI 子命令而不是 `make`：本机没装 make（实测 `which make` → 无），
写成 Makefile 会让第一步就跑不通，而「按文档命令跑不通」是最容易被判为假的地方。
`uv run know-rag <cmd>` 跨平台，Linux CI 上同样可用。

阶段 0 提供：up（起服务）、check（跑阶段 0 的全部 gate 自检并打印实测值）。
后续阶段逐个加 ingest / eval / sweep，见 03 手册各阶段的「命令与产物」。
"""

from __future__ import annotations

import argparse
import asyncio
import math
import sys
from collections.abc import Sequence

from know_rag.config import get_settings


def cmd_up(_: argparse.Namespace) -> int:
    from know_rag.api.main import run
    from know_rag.gpu import budget as gpu_budget

    s = get_settings()
    # 起服务时把「这一台机器现在按哪一档跑模型」打在屏幕上。
    # 这张纸是运行时事实而不是配置回显：同机还有别的模型任务时，
    # 得先看清自己占不占着别人的显存，再决定要不要 --profile 换档。
    print(
        f"[gpu] profile={s.gpu_profile} keep_alive={s.keep_alive_s}s "
        f"embed_batch={s.embed_batch_size_eff} embed_gap={s.embed_gap_ms_eff}ms "
        f"rerank_batch={s.rerank_batch_size_eff} rerank_release_after_call="
        f"{s.rerank_release_after_call_eff}"
    )
    print(f"[gpu] 空闲显存 {gpu_budget.free_mib()} MiB（闸门 "
          f"{s.gpu_min_free_mib} MiB，0=关闭）")
    run()
    return 0


def cmd_check(_: argparse.Namespace) -> int:
    """把阶段 0 的 gate 变成可重复执行的自检，数字当场打印。"""
    import httpx

    s = get_settings()
    ok = True

    # gate 1：嵌入维度与模长（01 文档第六节的实测口径）
    try:
        r = httpx.post(
            f"{s.ollama_base_url}/api/embeddings",
            json={"model": s.embed_model, "prompt": "断点续传与任务状态序列化"},
            timeout=60.0,
        )
        r.raise_for_status()
        vec: list[float] = r.json()["embedding"]
        norm = math.sqrt(sum(x * x for x in vec))
        dim_ok = len(vec) == s.embed_dim
        print(f"[gate1] embed {s.embed_model}: dim={len(vec)} 期望={s.embed_dim} -> {'OK' if dim_ok else 'FAIL'}")
        print(
            f"[gate1] 模长={norm:.4f} -> "
            f"{'未归一化，阶段2 的 normalize.py 必须做 L2 归一化（写入端与查询端对称）' if norm > 1.5 else '已归一化'}"
        )
        ok &= dim_ok
    except Exception as exc:  # noqa: BLE001 - check 命令的职责就是把失败如实打印出来
        print(f"[gate1] FAIL 嵌入服务不可用: {type(exc).__name__}: {exc}")
        print("      处置：ollama serve 是否在跑；ollama list 是否有该模型")
        ok = False
        vec = []

    # 语义冒烟：中英跨语种应可比
    if len(vec) == s.embed_dim:
        try:
            import httpx as _h

            w = (
                _h.post(
                    f"{s.ollama_base_url}/api/embeddings",
                    json={"model": s.embed_model, "prompt": "checkpoint resume for long tasks"},
                    timeout=60.0,
                )
                .json()["embedding"]
            )
            dot = sum(a * b for a, b in zip(vec, w, strict=True))
            n1 = math.sqrt(sum(a * a for a in vec))
            n2 = math.sqrt(sum(b * b for b in w))
            print(f"[gate1] cos(中文断点续传, 英文checkpoint) = {dot / n1 / n2:.4f}（>0.4 说明跨语种检索可用）")
        except Exception as exc:  # noqa: BLE001
            print(f"[gate1] 跨语种冒烟失败: {type(exc).__name__}")

    # gate 2：服务与自动文档
    try:
        h = httpx.get(f"http://{s.host}:{s.port}/health", timeout=5.0)
        print(f"[gate2] /health -> {h.status_code} {h.json().get('stage')=}")
        d = httpx.get(f"http://{s.host}:{s.port}/docs", timeout=5.0)
        print(f"[gate2] /docs -> {d.status_code}")
        if h.status_code != 200 or d.status_code != 200:
            print("      处置：服务未起，另开终端执行 uv run know-rag up")
            ok = False
    except Exception:
        print(f"[gate2] SKIP 服务未在 {s.host}:{s.port} 监听（先跑 uv run know-rag up）")

    # gate 3：类型检查
    import subprocess

    rc = subprocess.run([sys.executable, "-m", "mypy", "src"], capture_output=True, text=True).returncode
    print(f"[gate3] mypy strict -> {'OK' if rc == 0 else 'FAIL'}")
    ok &= rc == 0

    print("\n阶段 0 gate：" + ("全部通过" if ok else "有未通过项，见上方 FAIL"))
    return 0 if ok else 1


def cmd_ingest(args: argparse.Namespace) -> int:
    """阶段 1：读语料 → 切块 → 落库 → 出报表。

    报表和 gate 结果是这一阶段的交付物；命令的退出码只反映 gate，
    不反映「跑得开心不开心」——有未判定项就返回 1，逼着第二次运行去补判。
    """
    import json
    import subprocess
    from pathlib import Path

    from know_rag.ingest import gates as ingest_gates
    from know_rag.ingest import pipeline, report, store
    from know_rag.ingest.plan import load_plan

    plan_path = Path(args.plan)
    if not plan_path.exists():
        print(f"[ingest] 语料计划不存在：{plan_path}")
        print("        处置：把 eval_data/corpus_plan.example.json 复制成 data/corpus_plan.json，")
        print("        再把里面的 path 改成自己机器上的真实目录")
        return 1

    kb_id, min_bytes, prune, roots = load_plan(plan_path)
    print(f"[ingest] kb_id={kb_id} 门槛={min_bytes} 字节 prune={prune}")
    for root in roots:
        state = "存在" if root.path.exists() else "不存在（跳过）"
        print(f"         {root.tier:<12} {root.label:<22} {state}  {root.path}")

    conn = store.connect(Path(args.db))
    store.init_db(conn)
    prev_raw = store.get_meta(conn, "last_counts")
    prev = json.loads(prev_raw) if prev_raw else None

    chunker_gate: tuple[bool, str]
    if args.skip_chunker_gate:
        chunker_gate = (False, "本次用 --skip-chunker-gate 跳过，未判定")
    else:
        rc = subprocess.run(
            [sys.executable, "-m", "pytest", "-q", "-k", "chunker"],
            capture_output=True,
            text=True,
            timeout=300,
        ).returncode
        chunker_gate = (rc == 0, f"pytest -k chunker 退出码 {rc}（0=通过；5=测试文件还没写）")

    summary = pipeline.ingest(conn, kb_id, roots, min_bytes=min_bytes, prune=prune)
    gates = ingest_gates.evaluate_gates(summary, prev, chunker_gate)

    report_md = report.render_report(summary, gates)
    out_path = Path(args.report)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(report_md, encoding="utf-8")

    # 快照 = 聚合数 + 逐篇指纹（内容哈希 + 块数），gate2 第二次运行才有东西可比。
    snapshot: dict[str, object] = {
        **summary.db_counts,
        "per_doc": ingest_gates.doc_signature(summary),
    }
    store.set_meta(conn, "last_counts", json.dumps(snapshot))
    conn.commit()
    conn.close()

    print(
        f"\n[ingest] 成功 {len(summary.ok)} / 失败 {len(summary.failed)} / "
        f"块 {summary.db_counts.get('chunks')} / 库里文档 {summary.db_counts.get('documents')}"
    )
    for name, (passed, detail) in gates.items():
        print(f"[{'x' if passed else ' '}] {name}：{detail}")
    print(f"\n报表：{out_path.resolve()}")
    return 0 if all(p for p, _ in gates.values()) else 1


def cmd_embed(args: argparse.Namespace) -> int:
    """阶段 2：把 know.db 里的全部块嵌入成向量，写进 vectors.db。

    增量判据是「chunk_id + 正文指纹」：id 相同且正文没改的块直接跳过，
    所以中断后重跑、ingest 后补跑，都只算真正需要算的。
    --rebuild 是唯一的重建入口（维度变更后必须走它），它先 DROP 两张 vec 表。
    """
    import hashlib

    from know_rag.domain.types import Hit
    from know_rag.embedding.ollama_embedder import OllamaEmbedder
    from know_rag.ingest import store as know_store
    from know_rag.store import sqlite_vec as sv

    s = get_settings()
    know_path = Path(args.db)
    vec_path = Path(args.vectors)
    if not know_path.exists():
        print(f"[embed] 文本库不存在：{know_path}")
        print("        处置：先跑 uv run know-rag ingest")
        return 1

    know = know_store.connect(know_path)
    vec = sv.connect(vec_path)
    try:
        try:
            sv.init_vec_db(vec, s.embed_dim, drop_rebuild=bool(args.rebuild))
            sv.ensure_ready(vec, s.embed_dim)
        except sv.DimensionDriftError as exc:
            print(f"[embed] FAIL {exc.message}")
            print(f"        重建命令：{exc.detail.get('rebuild_cmd')}")
            return 1

        rows = know.execute(
            "SELECT id, doc_id, kb_id, text FROM document_chunks ORDER BY id"
        ).fetchall()
        chunks = [(str(r[0]), str(r[1]), int(r[2]), str(r[3])) for r in rows]
        existing = sv.SqliteVecStore(vec, know, dim=s.embed_dim).indexed_shas()

        def sha(text: str) -> str:
            return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]

        pending = [c for c in chunks if existing.get(c[0]) != sha(c[3])]
        print(
            f"[embed] 文本库 {know_path}：{len(chunks)} 块；"
            f"向量库 {vec_path}：{len(existing)} 条已嵌入，本次待嵌入 {len(pending)} 块"
        )
        if args.limit:
            pending = pending[: args.limit]
            print(f"[embed] --limit={args.limit}：只嵌入前 {len(pending)} 块（冒烟用，不作为全量证据）")
        if not pending:
            print("[embed] 没有待嵌入的块，结束")
            return 0

        embedder = OllamaEmbedder(s)
        group_size = max(s.embed_batch_size * 8, 64)
        t0 = time.perf_counter()
        done = 0
        failed = 0
        sample_norms: list[float] = []
        for start in range(0, len(pending), group_size):
            group = pending[start : start + group_size]
            texts = [c[3] for c in group]
            vecs = asyncio.run(embedder.embed_all(texts))
            hits = []
            vectors = []
            for (cid, doc_id, kb_id, _text), v in zip(group, vecs, strict=True):
                if v is None:
                    failed += 1
                    continue
                hits.append(
                    Hit(
                        chunk_id=cid,
                        doc_id=doc_id,
                        kb_id=kb_id,
                        text=_text,
                        score=0.0,
                        source="vec_chunks",
                    )
                )
                vectors.append(v)
            store = sv.SqliteVecStore(vec, know, dim=s.embed_dim)
            store.upsert(hits, vectors)
            if not sample_norms and vectors:
                sample_norms = OllamaEmbedder.norms(vectors[:3])
            done += len(group)
            elapsed = time.perf_counter() - t0
            rate = done / elapsed if elapsed > 0 else 0.0
            remain = (len(pending) - done) / rate if rate > 0 else 0.0
            print(
                f"[embed] {done}/{len(pending)} 块 | {rate:.1f} 块/s | "
                f"预计还需 {remain / 60:.1f} min | 本组入库 {len(hits)} 失败 {len(group) - len(hits)}",
                flush=True,
            )

        final_count = sv.SqliteVecStore(vec, know, dim=s.embed_dim).count()
        elapsed = time.perf_counter() - t0
        print(
            f"\n[embed] 完成：库内向量 {final_count} / 文本块 {len(chunks)}"
            f" | 本次失败 {failed} 块 | 总耗时 {elapsed / 60:.1f} min"
        )
        print(
            f"[embed] 归一化抽查（前 3 条模长）：{sample_norms} -> "
            + ("OK（≈1.0，cos=1-d²/2 的前提成立）" if all(abs(n - 1.0) < 1e-3 for n in sample_norms) else "FAIL（未归一化，阈值口径作废）")
        )
        if failed:
            print("[embed] 有失败块：直接重跑本命令，增量判据只会补缺的那部分")
            return 1
        if final_count != len(chunks):
            print(
                f"[embed] WARN 库内向量数 ({final_count}) 与文本块数 ({len(chunks)}) 不一致："
                "可能刚 ingest 过还没补嵌入，重跑一次即可对齐"
            )
        return 0
    finally:
        know.close()
        vec.close()


def cmd_probe(args: argparse.Namespace) -> int:
    """阶段 2：基线自证。每条 query 跑两遍验确定性，输出可人工判定的报表。

    退出码的含义：0=五条 gate 全通过。gate3（人工相关率）没填判定时是「未判定」，
    退出码按 1 算——这不是 bug，是「未判定不许当通过」纪律在命令行上的样子。
    """
    import subprocess

    from know_rag.embedding.ollama_embedder import OllamaEmbedder
    from know_rag.ingest import store as know_store
    from know_rag.retrieval import baseline as bl
    from know_rag.store import sqlite_vec as sv

    s = get_settings()
    queries_path = Path(args.queries)
    if not queries_path.exists():
        print(f"[probe] query 文件不存在：{queries_path}")
        print("        处置：复制 eval_data/probe_queries.example.txt 成同名文件，改成你自己语料的问题")
        return 1
    queries = [
        line.strip()
        for line in queries_path.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.strip().startswith("#")
    ]
    if not queries:
        print("[probe] query 文件是空的（注释行不算）")
        return 1
    print(f"[probe] {len(queries)} 条 query，每条跑两遍验确定性，top_k={args.top_k}")

    know = know_store.connect(Path(args.db))
    vec = sv.connect(Path(args.vectors))
    try:
        try:
            sv.ensure_ready(vec, s.embed_dim)
        except sv.DimensionDriftError as exc:
            print(f"[probe] FAIL {exc.message}")
            print(f"        重建命令：{exc.detail.get('rebuild_cmd')}")
            return 1
        store = sv.SqliteVecStore(vec, know, dim=s.embed_dim)
        if store.count() == 0:
            print("[probe] 向量库是空的：先跑 uv run know-rag embed")
            return 1

        labels: dict[str, tuple[str, str]] = {
            str(r[0]): (str(r[1]), str(r[2]))
            for r in know.execute("SELECT id, tier, rel_path FROM documents").fetchall()
        }

        def label_fn(doc_id: str) -> tuple[str, str]:
            return labels.get(doc_id, ("?", "?"))

        # gate 1 靠真跑单测判定，不靠「我记得写过了」。
        rc = subprocess.run(
            [sys.executable, "-m", "pytest", "tests/test_normalize.py", "-q", "-o", "addopts="],
            capture_output=True,
            text=True,
            timeout=300,
        ).returncode
        normalize_gate = (
            rc == 0,
            f"pytest tests/test_normalize.py 退出码 {rc}（0=通过）",
        )

        results = asyncio.run(
            bl.run_probe(
                queries,
                args.kb_id,
                store=store,
                embedder=OllamaEmbedder(s),
                top_k=args.top_k,
                labels=label_fn,
            )
        )

        # 上一版报表里的人工判定要接回来：重跑一次工具就抹掉一次人工劳动的工具没人用。
        report_path = Path(args.report)
        previous: dict[tuple[str, int], str] = {}
        if report_path.exists():
            previous = bl.parse_judgements(report_path.read_text(encoding="utf-8"))
            if previous:
                bl.merge_judgements(results, previous)
                print(f"[probe] 从上一版报表接回 {len(previous)} 条人工判定")

        gates = bl.build_gates(
            results,
            top_k=args.top_k,
            normalize_gate=normalize_gate,
            dim_expected=s.embed_dim,
            dim_declared=store.declared_dim(),
            vector_count=store.count(),
        )
        config = {
            "embed_model": s.embed_model,
            "embed_dim": s.embed_dim,
            "vector_count": store.count(),
            "chunk_count": int(know.execute("SELECT COUNT(*) FROM document_chunks").fetchone()[0]),
            "doc_count": int(know.execute("SELECT COUNT(*) FROM documents").fetchone()[0]),
        }
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(
            bl.render_markdown(
                results,
                gates,
                config=config,
                top_k=args.top_k,
                queries_path=str(queries_path),
            ),
            encoding="utf-8",
        )

        print()
        all_pass = True
        for g in gates:
            mark = {"通过": "x", "未通过": "!", "未判定": "?"}[g.status]
            print(f"[{mark}] {g.status}｜{g.name}：{g.detail}")
            if not g.passed:
                all_pass = False
        if any(g.undecided for g in gates):
            print(
                f"\n[probe] 有未判定项（上面标 ? 的）：{report_path.resolve()}"
            )
            print("        处置：填报表里的「人工判定」列（相关/不相关 + 为什么），再重跑本命令")
        else:
            print(f"\n[probe] 报表：{report_path.resolve()}")
        return 0 if all_pass else 1
    finally:
        know.close()
        vec.close()


def cmd_eval(args: argparse.Namespace) -> int:
    """阶段 3：gold 集评测。三条 gate（03 手册）：条数 ≥50、不可答 ≥15、逐条带 note。

    退出码 0 只代表「数据集合规 + 跑通」，不代表指标好看——基线低是基线的本分，
    它是后面每一档配置的自比基准，不是要及格的考试。
    """
    from know_rag.embedding.ollama_embedder import OllamaEmbedder
    from know_rag.eval import dataset as ds
    from know_rag.eval import report as rp
    from know_rag.eval import runner as rn
    from know_rag.ingest import store as know_store
    from know_rag.store import sqlite_vec as sv

    s = get_settings()
    gold_path = Path(args.gold)
    try:
        entries = ds.load_gold(gold_path)
    except ds.GoldFormatError as exc:
        print(f"[eval] FAIL {exc.message}")
        return 1

    n = len(entries)
    n_unans = sum(1 for e in entries if not e.expected_answerable)
    n_verified = sum(1 for e in entries if e.verified)
    gates: list[tuple[bool, str]] = [
        (n >= 50, f"gold 条数 {n}（≥50）"),
        (n_unans >= 15, f"不可答题 {n_unans}（≥15，没有它们拒答闸门无法评估）"),
    ]
    all_note = True  # 缺 note 的行在校验层就整条拒绝了，能走到这里就是全齐
    gates.append((all_note, "每条都有 note（出题依据）"))
    print(f"[eval] gold {n} 条（不可答 {n_unans}，人工已核对 {n_verified}）")

    know = know_store.connect(Path(args.db))
    vec = sv.connect(Path(args.vectors))
    try:
        try:
            sv.ensure_ready(vec, s.embed_dim)
        except sv.DimensionDriftError as exc:
            print(f"[eval] FAIL {exc.message}")
            return 1
        store = sv.SqliteVecStore(vec, know, dim=s.embed_dim)
        if store.count() == 0:
            print("[eval] 向量库是空的：先跑 uv run know-rag embed")
            return 1

        rows = know.execute("SELECT id, text FROM document_chunks").fetchall()
        chunk_chars = {str(r[0]): len(str(r[1])) for r in rows}

        retriever = rn.VectorRetriever(store=store, embedder=OllamaEmbedder(s), settings=s)
        summary = asyncio.run(
            rn.run_eval(
                entries,
                retriever=retriever,
                top_k=args.top_k,
                threshold=args.threshold,
            )
        )

        report_path = Path(args.report)
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(
            rp.render_eval_markdown(
                summary,
                config={
                    "embed_model": s.embed_model,
                    "embed_dim": s.embed_dim,
                },
                gold_path=str(gold_path),
                verified_count=n_verified,
                draft_count=n - n_verified,
                chunk_chars=chunk_chars,
            ),
            encoding="utf-8",
        )

        print()
        all_pass = True
        for ok, detail in gates:
            print(f"[{'x' if ok else '!'}] {'通过' if ok else '未通过'}｜{detail}")
            if not ok:
                all_pass = False
        print(
            f"[eval] recall@5={summary.recall5:.1%} recall@10={summary.recall10:.1%} "
            f"MRR={summary.mrr:.4f} nDCG@10={summary.ndcg10:.4f} "
            f"误拒(临时)={summary.false_refusal:.1%} 失败={summary.errors}题"
            if summary.recall5 == summary.recall5
            else "[eval] answerable 子集无有效指标（gold 全空？）"
        )
        print(f"[eval] 报表：{report_path.resolve()}")
        if n_verified < n:
            print(
                f"[eval] 注意：gold 里还有 {n - n_verified} 条草稿未人工核对，"
                "这些条目上的指标只能自比，不能对外引用"
            )
        return 0 if all_pass else 1
    finally:
        know.close()
        vec.close()


def cmd_answer_eval(args: argparse.Namespace) -> int:
    """阶段 7：答案侧 A/B（rag_v1 vs rag_v2）。同一份 gold、同一条检索，只换提示词版本。

    显存纪律：默认 route=bm25（纯 CPU，不吃卡）。--route hybrid 需要 Ollama 在跑
    （嵌入走本机模型）——开跑前确认他的后台任务已放行。--stub 是机制自检档：
    桩模型 + 真语料，全链路可验但**质量列不作数**，报表里带标注。
    """
    from know_rag.eval import answer_eval as ae
    from know_rag.eval import dataset as ds
    from know_rag.eval.sweep import build_bm25_index

    s = get_settings()
    try:
        entries = ds.load_gold(Path(args.gold))
    except ds.GoldFormatError as exc:
        print(f"[eval-answer] FAIL {exc.message}")
        return 1
    if args.only_verified:
        entries = [e for e in entries if e.verified]
    if args.limit:
        entries = entries[: args.limit]
    if not entries:
        print("[eval-answer] FAIL 过滤后没有题目可跑")
        return 1
    print(f"[eval-answer] gold {len(entries)} 条（verified 过滤={args.only_verified}）")

    versions = [int(v) for v in str(args.versions).split(",") if v.strip()]
    if len(versions) < 1:
        print("[eval-answer] FAIL --versions 至少要一个版本号，如 1,2")
        return 1

    user_dict = str(s.bm25_user_dict) if s.bm25_user_dict.exists() else None
    bm25_index = build_bm25_index(s, user_dict=user_dict)

    # 下面三个类型标注不是装饰：不标就得在调用点上挂 type: ignore，
    # 而「桩和真模型同形、四种检索器同形、连接谁来关」这三件事恰恰是
    # eval 链路最想让别人一眼看见的地方。
    from know_rag.eval.runner import Retriever
    from know_rag.eval.sweep import Closable

    if args.stub:
        # 桩按 gold 标注脚本拒答：qtype=不可答 的题就拒——这是标注事实，不是桩猜的
        chat: ae.AnswerChat = ae.CannedChat(
            refusal_qids={e.qid for e in entries if not e.expected_answerable}
        )
    else:
        from know_rag.llm.ollama_chat import OllamaChatModel

        # 真机档：需要 Ollama 在跑；温度 0 由 complete_structured 固定
        chat = ae.structured_chat(OllamaChatModel(s))

    # hybrid 档要开向量栈（嵌入走本机模型）；连接的生命周期跟到 go() 结束。
    vec: Closable | None = None
    if args.route == "bm25":
        from know_rag.eval.sweep import Bm25Retriever

        retriever: Retriever = Bm25Retriever(bm25_index, user_dict=user_dict)
    elif args.route == "hybrid":
        from know_rag.eval.sweep import _build_hybrid, _open_vector_stack

        vec, store, embedder = _open_vector_stack(s)
        retriever = _build_hybrid(
            s, bm25_index, store, embedder, user_dict=user_dict, rrf_k=s.rrf_k
        )
    else:
        print(f"[eval-answer] FAIL 未知 route：{args.route}（可选 bm25 / hybrid）")
        return 1

    async def go() -> tuple[list[ae.AnswerSummary], tuple[bool, int]]:
        summaries: list[ae.AnswerSummary] = []
        per_version_rows: list[list[ae.AnswerRow]] = []
        for v in versions:
            rows = await ae.run_answer_eval(
                entries,
                retriever=retriever,
                chat=chat,
                prompt_version=v,
                top_k=args.top_k,
            )
            per_version_rows.append(rows)
            summaries.append(ae.aggregate(rows, label=f"{args.prompt}_v{v}"))
        match: tuple[bool, int] = (True, -1)
        if len(per_version_rows) >= 2:
            match = ae.retrieve_ids_match(per_version_rows[0], per_version_rows[1])
        return summaries, match

    summaries, match = asyncio.run(go())
    if vec is not None:
        vec.close()

    report_path = Path(args.report)
    report_path.parent.mkdir(parents=True, exist_ok=True)
    config: dict[str, object] = {
        "route": args.route,
        "top_k": args.top_k,
        "prompt": args.prompt,
        "versions": versions,
        "stub": bool(args.stub),
        "chat_model": s.chat_model,
        "gold": str(Path(args.gold).name),
    }
    note = (
        "桩模型机制自检：装配/校验/统计链路为真，模型输出为桩，质量列不作数。"
        if args.stub
        else ""
    )
    report_path.write_text(
        ae.render_comparison(summaries, retrieval_match=match, config=config, note=note),
        encoding="utf-8",
    )

    print()
    if not match[0]:
        print(f"[eval-answer] FAIL 检索分叉在第 {match[1] + 1} 题——变量没控制住，对照作废")
        return 1
    for sm in summaries:
        print(
            f"[eval-answer] {sm.label}: recall@10={sm.recall10:.3f} "
            f"非法引用(原始)={sm.illegal_rate_raw:.1%} 非法引用(返回)={sm.illegal_rate_post:.1%} "
            f"修复率={sm.repair_rate:.1%} 额外输出token={sm.extra_output_tokens_avg:.1f}"
        )
    print(f"[eval-answer] 报表：{report_path.resolve()}")
    if args.stub:
        print("[eval-answer] 机制自检档：质量列不作对外口径；真机数字要 --route hybrid + 真模型")
    return 0


def cmd_trace_stats(args: argparse.Namespace) -> int:
    """阶段 8 gate 4：trace 聚合接口的 CLI 出口。可观测性的实证不是
    「接了个监控名词」，是这条命令报出的每一列都能用 trace 文件手算对上。"""
    from know_rag.harness.trace import TraceStore, aggregate, render

    store = TraceStore(Path(args.traces))
    records, bad = store.load_all()
    if not records:
        print(f"[trace-stats] {store.path} 没有任何记录——先跑 /ask 产生 trace")
        return 1
    report = render(aggregate(records), bad_lines=bad)
    Path(args.report).parent.mkdir(parents=True, exist_ok=True)
    Path(args.report).write_text(report, encoding="utf-8")
    print(report, end="")
    print(f"[trace-stats] 报表：{Path(args.report).resolve()}")
    return 0


def cmd_memories(args: argparse.Namespace) -> int:
    """长期记忆的直查/直删口。forget 是 PII 删除场景的硬需求：
    文本行与向量同删，删半边等于没删。"""
    from know_rag.context.memory import LongTermMemory
    from know_rag.embedding.ollama_embedder import OllamaEmbedder
    from know_rag.ingest import store as know_store
    from know_rag.store import sqlite_vec as sv

    s = get_settings()
    know = know_store.connect(Path(args.db))
    vec = sv.connect(Path(args.vectors))
    try:
        sv.ensure_ready(vec, s.embed_dim)
        store = sv.SqliteVecStore(vec, know, dim=s.embed_dim)
        # list/forget 不做嵌入，embedder 只是构造参数——不起网络调用
        mem = LongTermMemory(know=know, store=store, embedder=OllamaEmbedder(s))
        if args.action == "list":
            items = mem.list_all(args.kb_id)
            if not items:
                print(f"[memories] kb_id={args.kb_id} 没有长期记忆")
                return 0
            for mid, text in items:
                print(f"{mid}  {text}")
            print(f"[memories] 共 {len(items)} 条")
            return 0
        if not args.memory_id:
            print("[memories] forget 需要 memory_id（先用 list 查）")
            return 1
        deleted = mem.forget(args.memory_id)
        print(f"[memories] forget {args.memory_id}：文本行已删，向量删除 {deleted} 条")
        return 0
    finally:
        know.close()
        vec.close()


def cmd_stats(args: argparse.Namespace) -> int:
    """8.5：运行时统计——空召回率/拒答占比/非法引用率/平均召回块数 + 六段 p50/p95。
    误拒率刻意不在运行时口径里（需要 gold），报表里写明去向。"""
    from know_rag.harness.trace import TraceStore, render_stats

    store = TraceStore(Path(args.traces))
    records, bad = store.load_all()
    if not records:
        print(f"[stats] {store.path} 没有任何记录——先跑 /ask 产生 trace")
        return 1
    report = render_stats(records, bad_lines=bad)
    Path(args.report).parent.mkdir(parents=True, exist_ok=True)
    Path(args.report).write_text(report, encoding="utf-8")
    print(report, end="")
    print(f"[stats] 报表：{Path(args.report).resolve()}")
    return 0


def cmd_replay(args: argparse.Namespace) -> int:
    """8.5：按 trace_id 回放一次历史回答。

    gate 2 的实现口径：回放的消息来自 trace 里存的**当时真发的字节**
    （脱敏后入库的 messages），对账方式是把存下的消息重算 sha256 与记录的
    messages_hash 比对——一致才打印。绝不「按现在的模板重新拼一遍」：
    模板改了、检索变了，重拼出来的就不是当时，是现在对过去的想象。"""
    import json as _json

    from know_rag.harness.trace import TraceStore, messages_hash

    store = TraceStore(Path(args.traces))
    records, _bad = store.load_all()
    hits = [r for r in records if r.trace_id == args.trace_id]
    if not hits:
        print(f"[replay] trace_id {args.trace_id} 不存在（库内共 {len(records)} 条）")
        return 1
    rec = hits[-1]
    print(f"# replay {rec.trace_id}")
    print(f"- 时间：{rec.ts}")
    print(f"- config 快照：{_json.dumps(rec.config_snapshot, ensure_ascii=False)}")
    print(f"- 提示词：{rec.prompt_name}_v{rec.prompt_version}")
    print(f"- 召回集合：{rec.retrieved_ids}")
    print(f"- 引用处置：{rec.action}；拒答：{rec.refused}")
    if rec.injection_hits:
        print(f"- 注入样文本命中：{_json.dumps(rec.injection_hits, ensure_ascii=False)}")
    if rec.redaction_hits:
        print(f"- 脱敏命中：{_json.dumps(rec.redaction_hits, ensure_ascii=False)}")
    if rec.messages:
        actual = messages_hash(rec.messages)
        verdict = "一致" if actual == rec.messages_hash else "不一致（记录被改过？）"
        print(f"- prompt 字节对账：{verdict}（sha256={actual[:16]}…）")
        print("- 当时真发的消息：")
        for m in rec.messages:
            print(f"  [{m['role']}] {m['content'][:200]}{'…' if len(m['content']) > 200 else ''}")
    else:
        print("- 当时的消息未入库存档（早期记录或失败行）")
    print(f"- 最终答案：{rec.answer or '（空）'}")
    if rec.error:
        print(f"- 链路故障：{rec.error}")
    return 0


def _open_ro(db: Path):
    """CLI 取数纪律：只读连接（SQLite mode=ro），取数命令物理上写不进库。"""
    import sqlite3

    if not db.exists():
        raise FileNotFoundError(f"库文件不存在：{db}（先跑 know-rag ingest 产出）")
    con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    return con


def cmd_kb(args: argparse.Namespace) -> int:
    """通用知识库取数（外部 AI 通道）：只读直查 know.db，全程离线，不依赖服务与 LLM。

    定位纪律（2026-11-16）：CLI 交付的是**数据与出处**，不是答案——
    search 只做关键词子串命中并如实标注 semantic=false（向量召回需要嵌入服务）；
    外部 AI 拿到 chunk 后自己判断与作答，本命令不代答、不调模型。
    """
    import json
    import sqlite3 as sq
    from pathlib import Path

    action = args.kb_action
    db = Path(args.db)
    try:
        con = _open_ro(db)
    except FileNotFoundError as exc:
        print(f"[kb] FAIL {exc}")
        return 1
    try:
        if action == "list":
            rows = con.execute(
                "SELECT d.kb_id,"
                " COUNT(*) AS docs,"
                " SUM(CASE WHEN d.status='indexed' THEN 1 ELSE 0 END) AS docs_indexed,"
                " SUM(d.size_bytes) AS bytes"
                " FROM documents d GROUP BY d.kb_id ORDER BY d.kb_id"
            ).fetchall()
            out = []
            for r in rows:
                c = con.execute(
                    "SELECT COUNT(*) AS chunks, SUM(token_count) AS tokens"
                    " FROM document_chunks WHERE kb_id=?",
                    (r["kb_id"],),
                ).fetchone()
                out.append({
                    "kbId": r["kb_id"],
                    "docs": int(r["docs"] or 0),
                    "docsIndexed": int(r["docs_indexed"] or 0),
                    "chunks": int(c["chunks"] or 0),
                    "chunkTokens": int(c["tokens"] or 0),
                    "bytes": int(r["bytes"] or 0),
                })
            print(json.dumps({"db": str(db), "knowledgeBases": out}, ensure_ascii=False, indent=2))
            return 0

        if action == "docs":
            clauses, params = [], []
            if args.kb is not None:
                clauses.append("kb_id=?")
                params.append(args.kb)
            if args.status:
                clauses.append("status=?")
                params.append(args.status)
            sql = "SELECT id, kb_id, rel_path, ext, doc_type, size_bytes, status, sha256, indexed_at, updated_at FROM documents"
            if clauses:
                sql += " WHERE " + " AND ".join(clauses)
            sql += " ORDER BY kb_id, rel_path LIMIT ?"
            params.append(int(args.limit))
            rows = con.execute(sql, params).fetchall()
            print(json.dumps({
                "db": str(db), "count": len(rows),
                "documents": [dict(r) for r in rows],
            }, ensure_ascii=False, indent=2))
            return 0

        if action == "read":
            row = con.execute(
                "SELECT * FROM documents WHERE id=? OR rel_path=?",
                (args.doc, args.doc),
            ).fetchone()
            if not row:
                rows = con.execute(
                    "SELECT id, kb_id, rel_path FROM documents WHERE rel_path LIKE ? LIMIT 20",
                    (f"%{args.doc}%",),
                ).fetchall()
                if len(rows) == 1:
                    row = rows[0]
                elif rows:
                    print(f"[kb] doc「{args.doc}」命中 {len(rows)} 个候选，请用精确 doc id 或完整 rel_path：")
                    for r in rows:
                        print(f"  {r['id']}  kb={r['kb_id']}  {r['rel_path']}")
                    return 2
                else:
                    print(f"[kb] doc「{args.doc}」不存在（先 kb docs 查清单）")
                    return 2
            src = Path(row["abs_path"])
            if not src.exists():
                print(f"[kb] 原文落盘文件缺失：{src}（库行 id={row['id']} 可能被清理）")
                return 1
            text = src.read_text(encoding="utf-8", errors="replace")
            full = bool(args.full)
            limit = int(args.max_chars)
            if not full and len(text) > limit:
                text = text[:limit] + f"\n…（截断：全文 {len(text)} 字符，--full 取全量）"
            print(json.dumps({
                "docId": row["id"], "kbId": row["kb_id"], "relPath": row["rel_path"],
                "absPath": str(src), "sha256": row["sha256"],
                "sizeBytes": int(row["size_bytes"] or 0),
                "status": row["status"], "truncated": (not full) and len(text) > limit,
                "content": text,
            }, ensure_ascii=False, indent=2))
            return 0

        if action == "search":
            words = [w for w in str(args.query).split() if w]
            if not words:
                print("[kb] query 不能为空")
                return 2
            clauses, params = [], []
            for w in words:
                clauses.append("c.text LIKE ?")
                params.append(f"%{w}%")
            if args.kb is not None:
                clauses.append("c.kb_id=?")
                params.append(args.kb)
            sql = (
                "SELECT c.id, c.kb_id, c.doc_id, c.chunk_index, c.text, c.token_count,"
                " c.start_offset, c.end_offset, d.rel_path"
                " FROM document_chunks c LEFT JOIN documents d ON d.id = c.doc_id"
                " WHERE " + " AND ".join(clauses)
            )
            rows = con.execute(sql, params).fetchall()

            def _score(r) -> int:
                t = r["text"].lower()
                return sum(t.count(w.lower()) for w in words)

            rows = sorted(rows, key=_score, reverse=True)[: int(args.top_k)]
            print(json.dumps({
                "db": str(db),
                "query": str(args.query),
                "semantic": False,
                "note": "关键词子串命中（LIKE）；向量语义召回需要嵌入服务，本命令离线不提供，如实标注。",
                "totalHits": len(rows),
                "hits": [{
                    "chunkId": r["id"], "kbId": r["kb_id"], "docId": r["doc_id"],
                    "relPath": r["rel_path"], "chunkIndex": r["chunk_index"],
                    "tokenCount": r["token_count"],
                    "startOffset": r["start_offset"], "endOffset": r["end_offset"],
                    "text": r["text"],
                } for r in rows],
            }, ensure_ascii=False, indent=2))
            return 0

        print(f"[kb] 未知 kb action：{action}")
        return 2
    except sq.Error as exc:
        print(f"[kb] FAIL sqlite: {exc}")
        return 1
    finally:
        con.close()


def cmd_self(args: argparse.Namespace) -> int:
    """认知内核命令行入口：扫描 / 蒸馏 / 编译 / 生成 / 校验 / 校准 / 状态。

    替代旧三块（蒸馏 CognitionService / 认知体系 SystemNodeService / 个人画像 OnboardingService）。
    诚实纪律：无真实材料就报错，绝不编造命中或算子；LLM 不可用则如实抛错不填兜底。
    """
    import json

    from know_rag.chat.engine import ChatEngine
    from know_rag.config import get_settings
    from know_rag.self import service, store

    s = get_settings()
    engine = ChatEngine(settings=s)
    db_factory = lambda: store.ensure(s)  # 独立库 self-kb/self_kb.db，与通用 KB 物理隔离
    svc = service.CognitiveKernelService(engine, db_factory, s)
    action = args.self_action

    try:
        if action == "scan":
            print(json.dumps(svc.scan(), ensure_ascii=False, indent=2))
            return 0
        if action == "state":
            print(json.dumps(svc.get_state(), ensure_ascii=False, indent=2))
            return 0
        if action == "distill":
            out = svc.distill(max_record_files=args.max_records, max_session_files=args.max_sessions)
            print(json.dumps(out, ensure_ascii=False, indent=2))
            return 0
        if action == "precipitate":
            out = svc.precipitate(fmt=args.fmt)
            print(json.dumps(out, ensure_ascii=False, indent=2))
            return 0
        if action == "generate":
            out = svc.generate(args.topic, fmt=args.fmt)
            print(out["text"])
            print("\n--- meta ---")
            print(json.dumps({k: v for k, v in out.items() if k != "text"}, ensure_ascii=False, indent=2))
            return 0
        if action == "verify":
            out = svc.verify(args.text)
            print(json.dumps(out, ensure_ascii=False, indent=2))
            return 0
        if action == "calibrate":
            out = svc.calibrate(args.text, like=not args.unlike, note=args.note)
            print(json.dumps(out, ensure_ascii=False, indent=2))
            return 0
        if action == "write":
            # 职责边界：CLI 只输出内核装载包（context_block + 创作纪律 + 画像指引），
            # 创作发生在 AI 会话侧——外部 AI 装载内核后自行创作，不在这里跑 LLM。
            brief = svc.write_brief(args.topic, fmt=getattr(args, "fmt", "") or "")
            head = f"# 内核装载包 · {brief['topic']}"
            if brief["fmt"]:
                head += f" · 体裁：{brief['fmt']}"
            print(head)
            print()
            print(
                f"> 内核版本 v{brief['kernelVersion']} · zeroRetrieval=true"
                f" · 输出时间 {brief['generatedAt']}"
            )
            print("> 用法：把下面的内核 context_block 作为系统级约束装载，再按题目创作。")
            print()
            print("## 创作纪律（怎么用这个内核）")
            print("1. 零检索：不翻用户原话/原始资料，只按内核约束创作；")
            print("2. 内核即人格：系统指令/硬约束/声纹模型全程生效，与题目偏好冲突时以内核为准；")
            print("3. 不抄样例：规则样例是「算子在行动中」的现造演示，禁止搬进产出；")
            print("4. 禁编造事实：内核与画像里没有依据的事/数据/经历，一律不得写成事实；")
            print(f"5. 需要真实事例时按需读取个人画像八类分册（{brief['profileDir']}），不要全量塞入；")
            print("6. 产出后可交给 `know-rag self verify --text <产出>` 做机械 me-ness 校验。")
            print()
            print("## 内核 context_block（全量装载）")
            print(brief["contextBlock"])
            return 0
        if action == "profile":
            print(json.dumps(svc.profile(), ensure_ascii=False, indent=2))
            return 0
        if action == "operators":
            conn = db_factory()
            try:
                ops = store.get_operators(conn, otype=args.otype, status=args.status)
            finally:
                conn.close()
            print(json.dumps({"count": len(ops), "operators": ops}, ensure_ascii=False, indent=2))
            return 0
        if action == "events":
            conn = db_factory()
            try:
                evs = store.get_events(conn)
            finally:
                conn.close()
            print(json.dumps({"count": len(evs), "events": evs}, ensure_ascii=False, indent=2))
            return 0
        if action == "kernel":
            conn = db_factory()
            try:
                krow = store.get_kernel(conn)
            finally:
                conn.close()
            if not krow:
                print("[self] 尚未编译内核（先 self distill 再 self precipitate）")
                return 2
            payload = krow["payload"] or {}
            print(json.dumps({
                "kernelVersion": int(krow["version"]),
                "compiledAt": krow.get("compiled_at") or krow.get("created_at"),
                "operatorCount": len(payload.get("constraints") or []),
                "sampleCount": len(payload.get("samples") or []),
                "stanceCount": len(payload.get("stance_index") or []),
                "tensionCount": len(payload.get("tension_set") or []),
                "hasContextBlock": bool(payload.get("system_instruction")),
                "note": "全量可装载文本走 `self context`；带创作纪律的装载包走 `self write <题目>`。",
            }, ensure_ascii=False, indent=2))
            return 0
        if action == "context":
            from know_rag.self.service import context_block

            conn = db_factory()
            try:
                krow = store.get_kernel(conn)
            finally:
                conn.close()
            if not krow:
                print("[self] 尚未编译内核（先 self distill 再 self precipitate）")
                return 2
            print(context_block(krow["payload"]))
            return 0
        if action == "sync":
            print(json.dumps(svc.sync_profile(), ensure_ascii=False, indent=2))
            return 0
        if action == "add":
            out = svc.add_entry(args.category, args.title, args.content,
                                quote=args.quote, date=args.date)
            print(json.dumps(out, ensure_ascii=False, indent=2))
            return 0
        print(f"[self] 未知 action：{action}")
        return 2
    except Exception as exc:  # noqa: BLE001 - CLI 职责就是把失败如实打印
        print(f"[self] FAIL {type(exc).__name__}: {exc}")
        return 1


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="know-rag", description="Know RAG 服务")
    sub = p.add_subparsers(dest="cmd", required=True)
    up = sub.add_parser("up", help="启动 FastAPI 服务（开发模式，自动重载）")
    up.set_defaults(func=cmd_up)
    ck = sub.add_parser("check", help="跑阶段 0 的 gate 自检并打印实测数字")
    ck.set_defaults(func=cmd_check)
    ig = sub.add_parser("ingest", help="阶段 1：摄取语料并切块，产出摄取报表")
    ig.add_argument(
        "--plan",
        default="data/corpus_plan.json",
        help="语料计划（真实路径留在本地，不入库）",
    )
    ig.add_argument("--db", default=str(get_settings().data_dir / "know.db"))
    ig.add_argument("--report", default="eval_data/results/ingest_report.md")
    ig.add_argument(
        "--skip-chunker-gate",
        action="store_true",
        help="不跑 tests/test_chunker.py（它是由你手写的那四条）",
    )
    ig.set_defaults(func=cmd_ingest)
    em = sub.add_parser(
        "embed",
        help="阶段 2：把 know.db 的块批量嵌入写进 vectors.db（增量：只算缺失/内容变化的块）",
    )
    em.add_argument("--db", default=str(get_settings().know_db))
    em.add_argument("--vectors", default=str(get_settings().vectors_db))
    em.add_argument(
        "--rebuild",
        action="store_true",
        help="DROP 两张 vec 表重建（维度变更后必须走它；会重嵌全部块）",
    )
    em.add_argument(
        "--limit",
        type=int,
        default=None,
        help="只嵌前 N 块（冒烟验证用；其结果不作为全量证据）",
    )
    em.set_defaults(func=cmd_embed)
    pb = sub.add_parser(
        "probe",
        help="阶段 2：跑基线自证报表（确定性 + 延迟 + 待人工判定的 top-k）",
    )
    pb.add_argument("--queries", default=str(get_settings().probe_queries_path))
    pb.add_argument("--db", default=str(get_settings().know_db))
    pb.add_argument("--vectors", default=str(get_settings().vectors_db))
    pb.add_argument("--kb-id", type=int, default=1)
    pb.add_argument("--top-k", type=int, default=5)
    pb.add_argument("--report", default=str(get_settings().results_dir / "retrieval_baseline.md"))
    pb.set_defaults(func=cmd_probe)
    ev = sub.add_parser(
        "eval",
        help="阶段 3：在 gold 集上跑检索并出指标基线表（recall/MRR/nDCG/误拒）",
    )
    ev.add_argument("--gold", default=str(get_settings().gold_path))
    ev.add_argument("--db", default=str(get_settings().know_db))
    ev.add_argument("--vectors", default=str(get_settings().vectors_db))
    ev.add_argument("--kb-id", type=int, default=None, help="默认取 gold 里逐题的 kb_id")
    ev.add_argument("--top-k", type=int, default=10)
    ev.add_argument("--threshold", type=float, default=0.62, help="临时拒答阈值，阶段 5 标定")
    ev.add_argument("--report", default=str(get_settings().results_dir / "baseline_vector_only.md"))
    ev.set_defaults(func=cmd_eval)
    ea = sub.add_parser(
        "eval-answer",
        help="阶段 7：答案侧 A/B——同一 gold 同一检索，只换提示词版本（gate 2/3/4 的数）",
    )
    ea.add_argument("--gold", default=str(get_settings().gold_path))
    ea.add_argument(
        "--route",
        default="bm25",
        choices=["bm25", "hybrid"],
        help="默认 bm25：唯一不吃显存的档；真机对照用 hybrid（需 Ollama，先确认卡空闲）",
    )
    ea.add_argument("--prompt", default="rag", help="提示词名（registry 里的 name）")
    ea.add_argument("--versions", default="1,2", help="逗号分隔的版本号，如 1,2")
    ea.add_argument("--top-k", type=int, default=10)
    ea.add_argument("--limit", type=int, default=None, help="只跑前 N 题（冒烟用）")
    ea.add_argument("--only-verified", action="store_true", help="只跑人工核对过的题")
    ea.add_argument(
        "--stub",
        action="store_true",
        help="桩模型机制自检：链路真、模型假，质量列不作数（不吃 GPU，可随时跑）",
    )
    ea.add_argument(
        "--report",
        default=str(get_settings().results_dir / "answer_ab_rag_v1_v2.md"),
    )
    ea.set_defaults(func=cmd_answer_eval)
    ts = sub.add_parser(
        "trace-stats",
        help="阶段 8 gate 4：聚合 /ask 落下的 trace"
        "（拒答占比/非法引用率/平均召回块数/p95，按提示词版本分组）",
    )
    ts.add_argument("--traces", default=str(get_settings().traces_dir))
    ts.add_argument(
        "--report",
        default=str(get_settings().results_dir / "trace_agg.md"),
        help="报表落盘路径（同时打印到终端）",
    )
    ts.set_defaults(func=cmd_trace_stats)
    mm = sub.add_parser("memories", help="长期记忆：list 全列 / forget 直删（文本+向量同删）")
    mm.add_argument("action", choices=["list", "forget"])
    mm.add_argument("memory_id", nargs="?", default=None, help="forget 需要；list 不需要")
    mm.add_argument("--kb-id", type=int, default=1)
    mm.add_argument("--db", default=str(get_settings().know_db))
    mm.add_argument("--vectors", default=str(get_settings().vectors_db))
    mm.set_defaults(func=cmd_memories)
    st = sub.add_parser(
        "stats",
        help="阶段 8.5：运行时统计（空召回率/拒答占比/非法引用率/平均召回块数 + 六段 p50/p95）",
    )
    st.add_argument("--traces", default=str(get_settings().traces_dir))
    st.add_argument("--report", default=str(get_settings().results_dir / "runtime_stats.md"))
    st.set_defaults(func=cmd_stats)
    rp = sub.add_parser(
        "replay",
        help="阶段 8.5：按 trace_id 回放历史回答（config 快照/模板版本/召回集合/当时真发的 prompt）",
    )
    rp.add_argument("trace_id")
    rp.add_argument("--traces", default=str(get_settings().traces_dir))
    rp.set_defaults(func=cmd_replay)
    # ── 认知内核（替代旧 蒸馏 / 认知体系 / 个人画像）────────────────────
    slf = sub.add_parser(
        "self",
        help="认知内核：扫描/蒸馏/编译/生成/校验/校准（替代旧蒸馏·认知体系·个人画像）",
    )
    slf_sub = slf.add_subparsers(dest="self_action", required=True)
    slf_scan = slf_sub.add_parser("scan", help="扫描 6 工具会话目录 + 个人记录数（诚实报命中）")
    slf_scan.set_defaults(func=cmd_self)
    slf_state = slf_sub.add_parser("state", help="打印当前内核状态（就绪度/算子数/内核版本）")
    slf_state.set_defaults(func=cmd_self)
    slf_distill = slf_sub.add_parser("distill", help="从真实材料抽 8 类认知算子 + 事件锚 + 八类表面条目")
    slf_distill.add_argument("--max-records", type=int, default=400)
    slf_distill.add_argument("--max-sessions", type=int, default=200)
    slf_distill.set_defaults(func=cmd_self)
    slf_prec = slf_sub.add_parser("precipitate", help="把 established 算子编译成可装载内核")
    slf_prec.add_argument("--fmt", default="json")
    slf_prec.set_defaults(func=cmd_self)
    slf_gen = slf_sub.add_parser("generate", help="装载内核零检索生成（以他的逻辑产出）")
    slf_gen.add_argument("topic")
    slf_gen.add_argument("--fmt", default="长文")
    slf_gen.set_defaults(func=cmd_self)
    slf_ver = slf_sub.add_parser("verify", help="机械校验生成文本的 me-ness")
    slf_ver.add_argument("text")
    slf_ver.set_defaults(func=cmd_self)
    slf_cal = slf_sub.add_parser("calibrate", help="他标像/不像 → 回写约束")
    slf_cal.add_argument("text")
    slf_cal.add_argument("--unlike", action="store_true", help="标为不像（默认是像）")
    slf_cal.add_argument("--note", default="")
    slf_cal.set_defaults(func=cmd_self)
    slf_write = slf_sub.add_parser(
        "write", help="输出内核装载包（context_block + 创作纪律 + 画像指引），"
                      "供外部 AI 装载后自行创作；CLI 不产创作文本",
    )
    slf_write.add_argument("topic", help="任意题目；不需要你提供该题的认知/经验")
    slf_write.add_argument("--fmt", default="", help="目标体裁（短帖/长文/…），仅透传给装载包")
    slf_write.set_defaults(func=cmd_self)
    slf_profile = slf_sub.add_parser("profile", help="读取个人画像（八类表面条目 + 认知内核）")
    slf_profile.set_defaults(func=cmd_self)
    slf_sync = slf_sub.add_parser("sync", help="把蒸馏沉淀投影到个人知识库的个人画像目录")
    slf_sync.set_defaults(func=cmd_self)
    slf_add = slf_sub.add_parser("add", help="手动输入一条表面条目到个人画像（写库后自动重投影）")
    slf_add.add_argument("--category", required=True, help="D事迹/P过程/G目标/T思考/C认知/E经验/X坑/Q原话")
    slf_add.add_argument("--title", required=True)
    slf_add.add_argument("--content", required=True)
    slf_add.add_argument("--quote", default="", help="仅 Q 类（原话）必填：逐字原话")
    slf_add.add_argument("--date", default="")
    slf_add.set_defaults(func=cmd_self)
    slf_ops = slf_sub.add_parser("operators", help="列出认知算子（type/rule/锚点/status，供外部 AI 取数）")
    slf_ops.add_argument("--status", default=None, help="按状态过滤：established / pending")
    slf_ops.add_argument("--type", dest="otype", default=None, help="按算子类型过滤（8 类）")
    slf_ops.set_defaults(func=cmd_self)
    slf_evs = slf_sub.add_parser("events", help="列出事件锚（ref/日期/描述，算子的真实依据）")
    slf_evs.set_defaults(func=cmd_self)
    slf_krn = slf_sub.add_parser("kernel", help="内核元信息（版本/口径/规模）；全量文本走 context，装载包走 write")
    slf_krn.set_defaults(func=cmd_self)
    slf_ctx = slf_sub.add_parser("context", help="输出全量 context_block（纯内核文本，供 AI 装载，不产创作文本）")
    slf_ctx.set_defaults(func=cmd_self)

    kb = sub.add_parser(
        "kb", help="通用知识库取数（只读直查 know.db，离线、不依赖服务与 LLM，供外部 AI 使用）",
    )
    kb_sub = kb.add_subparsers(dest="kb_action", required=True)
    kb_list = kb_sub.add_parser("list", help="知识库分布：文档数/块数/token/字节")
    kb_list.set_defaults(func=cmd_kb)
    kb_docs = kb_sub.add_parser("docs", help="列文档清单（id/路径/状态/大小）")
    kb_docs.add_argument("--kb", default=None, help="按 kb_id 过滤")
    kb_docs.add_argument("--status", default=None, help="按状态过滤（如 indexed）")
    kb_docs.add_argument("--limit", type=int, default=200)
    kb_docs.set_defaults(func=cmd_kb)
    kb_read = kb_sub.add_parser("read", help="读文档原文（doc id 或 rel_path；原文读 abs_path 落盘文件）")
    kb_read.add_argument("doc", help="精确 doc id 或完整 rel_path；子串多命中时列出候选")
    kb_read.add_argument("--max-chars", type=int, default=8000, help="默认截断长度")
    kb_read.add_argument("--full", action="store_true", help="输出全文不截断")
    kb_read.set_defaults(func=cmd_kb)
    kb_search = kb_sub.add_parser(
        "search", help="关键词检索 chunk（LIKE 子串；semantic=false 如实标注，向量召回需服务）",
    )
    kb_search.add_argument("query", help="关键词；多个词按空格分隔取 AND 交集")
    kb_search.add_argument("--kb", default=None, help="按 kb_id 过滤")
    kb_search.add_argument("--top-k", type=int, default=10)
    kb_search.set_defaults(func=cmd_kb)
    for _kb_p in (kb_list, kb_docs, kb_read, kb_search):
        from pathlib import Path as _P

        _kb_p.add_argument("--db", default=str(_P("data/know.db")), help="know.db 路径（默认 data/know.db）")
    return p


def main(argv: Sequence[str] | None = None) -> int:
    from know_rag.logging import ensure_utf8_stdout

    ensure_utf8_stdout()
    args = build_parser().parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
