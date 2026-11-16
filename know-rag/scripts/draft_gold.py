"""辅助出题脚本（阶段 3）：AI 生成 gold **草稿**，人工核对后才算标注。

产物：`eval_data/gold.draft.jsonl`（gitignore 覆盖整个目录模式下的本机文件）。
**这份文件不是评测集**——是给人核对的工作底稿。逐条确认「这题语料里真能答、
这几个 gold 块真回答了它」之后，把 verified 改成 true 并另存为 `eval_data/gold.jsonl`。

防两个坑（03 手册阶段 3）：
1. 不许拿文档标题直接当问题（BM25 天然满分，阶段 4 的提升会虚高）——提示词里显式禁。
2. gold 候选来自**当前检索器的 top 命中**，这有自我循环的风险（标注喂给检索器，
   指标天然好看），所以每条 note 都写明「草稿」且 verified=false；负责任的核对
   应该把检索没召回但你知道存在的块补进 gold——那才是对检索器有约束力的标注。

用法：uv run python scripts/draft_gold.py --answerable 45 --unanswerable 15
"""

from __future__ import annotations

import argparse
import asyncio
import json
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from know_rag.config import get_settings  # noqa: E402
from know_rag.domain.types import ChatMessage, Hit  # noqa: E402
from know_rag.embedding.ollama_embedder import OllamaEmbedder  # noqa: E402
from know_rag.ingest import store as know_store  # noqa: E402
from know_rag.llm.ollama_chat import OllamaChatModel  # noqa: E402
from know_rag.store import sqlite_vec as sv  # noqa: E402

QUESTION_PROMPT = (
    "下面是一段私有知识库的文档片段：\n\n{chunk}\n\n"
    "假设你是一个用户，会怎么用一句口语化的中文问出「这段能回答的问题」？要求：\n"
    "1. 用自然口语，不要照抄片段里的标题、术语原词（同义替换或换种问法）；\n"
    "2. 只输出问题本身，一行，不要编号、不要引号、不要解释；\n"
    "3. 问题必须能**只靠这段**回答。"
)

UNANSWERABLE_PROMPT = (
    "请出 {n} 个**日常生活/常识/时事**类的中文问题，它们绝对不可能被一个"
    "「个人知识库（内容是编程、自媒体运营、AI 工程等笔记）」回答。要求：\n"
    "1. 每行一个问题，不要编号；\n"
    "2. 口语化，像用户随口问的；\n"
    "3. 覆盖不同领域（天气、菜谱、体育、影视、地理、健康常识等），不要集中在同一类。"
)

# gold 候选的入选线：低于它的命中不进 relevant_chunk_ids（宁缺勿滥，人工再补）。
MIN_CANDIDATE_SCORE = 0.60


def _sample_chunks(know: object, n: int, seed: int) -> list[tuple[str, str]]:
    """跨文档均匀抽样：每篇最多取 2 块，避免 gold 被某一篇文档刷屏。"""
    rows = know.execute(  # type: ignore[attr-defined]
        "SELECT id, text FROM document_chunks ORDER BY id"
    ).fetchall()
    by_doc: dict[str, list[str]] = {}
    for cid, text in rows:
        by_doc.setdefault(str(cid).rsplit("_", 1)[0], []).append(str(text))
    rng = random.Random(seed)
    docs = list(by_doc)
    rng.shuffle(docs)
    picked: list[tuple[str, str]] = []
    for d in docs:
        if len(picked) >= n:
            break
        for text in rng.sample(by_doc[d], min(2, len(by_doc[d]))):
            if len(text) >= 200:  # 太短的块出不了好问题
                picked.append((d, text))
            if len(picked) >= n:
                break
    return picked


async def main_async(argv: list[str]) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--answerable", type=int, default=45)
    ap.add_argument("--unanswerable", type=int, default=15)
    ap.add_argument("--db", default=str(get_settings().know_db))
    ap.add_argument("--vectors", default=str(get_settings().vectors_db))
    ap.add_argument("--kb-id", type=int, default=1)
    ap.add_argument("--top-k", type=int, default=5)
    ap.add_argument("--out", default="eval_data/gold.draft.jsonl")
    ap.add_argument("--seed", type=int, default=20261016)
    args = ap.parse_args(argv)

    s = get_settings()
    know = know_store.connect(Path(args.db))
    vec = sv.connect(Path(args.vectors))
    chat = OllamaChatModel(s)
    try:
        sv.ensure_ready(vec, s.embed_dim)
        store = sv.SqliteVecStore(vec, know, dim=s.embed_dim)
        embedder = OllamaEmbedder(s)

        async def ask(question: str) -> str:
            r = await chat.complete(
                [ChatMessage(role="user", content=question)], temperature=0.7, max_tokens=120
            )
            return r.content.strip().strip('"「」')

        chunks = _sample_chunks(know, args.answerable, args.seed)
        if len(chunks) < args.answerable:
            print(f"[draft] 语料块不足：抽到 {len(chunks)}，目标 {args.answerable}")

        rows: list[dict[str, object]] = []
        for i, (_doc, text) in enumerate(chunks, start=1):
            try:
                q = await ask(QUESTION_PROMPT.render_user(chunk=text[:600]))
            except Exception as exc:  # noqa: BLE001
                print(f"[draft] 第 {i} 块出题失败：{type(exc).__name__}: {exc}")
                continue
            if not q or len(q) < 6:
                continue
            hits = await _retrieve(embedder, store, q, args.kb_id, args.top_k)
            cand = [
                (h.chunk_id, h.score) for h in hits if h.score >= MIN_CANDIDATE_SCORE
            ]
            if not cand:
                print(f"[draft] 第 {i} 块：问题「{q}」无达标候选，跳过（或人工补 gold）")
                continue
            relevance = {cid: (2 if j == 0 else 1) for j, (cid, _sc) in enumerate(cand)}
            rows.append(
                {
                    "qid": f"q{i:03d}",
                    "question": q,
                    "kb_id": args.kb_id,
                    "relevant_chunk_ids": [c for c, _ in cand],
                    "relevance": relevance,
                    "expected_answerable": True,
                    "qtype": "语义型",
                    "note": f"AI 草稿：由语料块 {cand[0][0][:12]}… 生成，"
                    "待人工核对（核对时检查 top 命中是否真回答问题，"
                    "检索漏掉的相关块请手动补进 gold）",
                    "verified": False,
                }
            )
            if i % 10 == 0:
                print(f"[draft] 可答题草稿 {i}/{len(chunks)}")

        r = await chat.complete(
            [
                ChatMessage(
                    role="user",
                    content=UNANSWERABLE_PROMPT.render_user(n=args.unanswerable),
                )
            ],
            temperature=0.9,
            max_tokens=600,
        )
        n_unans = 0
        for line in r.content.splitlines():
            line = line.strip().lstrip("0123456789.、- ")
            if len(line) < 6:
                continue
            n_unans += 1
            rows.append(
                {
                    "qid": f"u{n_unans:03d}",
                    "question": line,
                    "kb_id": args.kb_id,
                    "relevant_chunk_ids": [],
                    "relevance": {},
                    "expected_answerable": False,
                    "qtype": "不可答",
                    "note": "AI 草稿：日常常识类，与知识库领域无关，待人工核对确属不可答",
                    "verified": False,
                }
            )
            if n_unans >= args.unanswerable:
                break

        out = Path(args.out)
        # 一次性落盘：CLI 出口的一次性写不构成异步阻塞问题（跑批已在上面逐条 await）
        out.write_text(  # noqa: ASYNC240
            "\n".join(json.dumps(r_, ensure_ascii=False) for r_ in rows) + "\n",
            encoding="utf-8",
        )
        resolved = out.resolve()  # noqa: ASYNC240 —— 同上，一次性路径解析
        print(
            f"[draft] 写出 {len(rows)} 条草稿 → {resolved}"
            f"（可答 {len(rows) - n_unans} / 不可答 {n_unans}）"
        )
        print("[draft] 下一步：人工逐条核对，verified 改 true，另存为 eval_data/gold.jsonl")
        return 0
    finally:
        know.close()
        vec.close()


async def _retrieve(
    embedder: OllamaEmbedder, store: sv.SqliteVecStore, q: str, kb_id: int, k: int
) -> list[Hit]:
    from know_rag.retrieval.vector import vector_recall

    result = await vector_recall(q, kb_id, store=store, embedder=embedder, k=k)
    return list(result.hits)


def main() -> int:
    return asyncio.run(main_async(sys.argv[1:]))


if __name__ == "__main__":
    raise SystemExit(main())
