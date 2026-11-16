"""阶段 1 摄取链路的测试（readers / pipeline / store）。

`tests/test_chunker.py` 不在这个文件里——那四条由你手写（见 03 手册阶段 1 的分工），
这里只测「我写的那部分」：路径唯一性、幂等、prune、失败落库。
"""

from __future__ import annotations

from pathlib import Path

import pytest

from know_rag.errors import ParamError
from know_rag.ingest import gates as ingest_gates
from know_rag.ingest import pipeline, plan, scan, store

TIER = "L1-测试"


def make_root(label: str, path: Path) -> plan.CorpusRoot:
    return plan.CorpusRoot(tier=TIER, label=label, path=path)


def write_md(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


@pytest.fixture()
def conn(tmp_path: Path):  # type: ignore[no-untyped-def]
    c = store.connect(tmp_path / "t.db")
    store.init_db(c)
    return c


def test_same_dir_name_under_different_parents_does_not_collide(tmp_path: Path) -> None:
    """两个来源目录同名（都叫 docs）时 rel_path 必须区分开。

    这不是假想：本机实测 Know/docs 与 OpenAPP/Service/docs 撞出 10 个相同 rel_path，
    327 篇只有 318 行进库，剩下 9 篇被静默覆盖。
    """
    a = tmp_path / "one" / "docs"
    b = tmp_path / "two" / "docs"
    write_md(a / "note.md", "甲目录的笔记。" * 400)
    write_md(b / "note.md", "乙目录的笔记。" * 400)

    roots = [make_root("a-docs", a), make_root("b-docs", b)]
    rels = [rel for _r, _p, rel in pipeline.iter_candidates(roots)]
    assert len(rels) == 2 and len(set(rels)) == 2, rels

    c = store.connect(tmp_path / "x.db")
    store.init_db(c)
    summary = pipeline.ingest(c, 1, roots, min_bytes=100)
    assert len(summary.ok) == 2
    assert store.counts(c, 1)["documents"] == 2


def test_plan_rejects_duplicate_tier_label(tmp_path: Path) -> None:
    import json

    plan = {
        "kb_id": 1,
        "min_bytes": 10,
        "roots": [
            {"tier": TIER, "label": "same", "path": str(tmp_path)},
            {"tier": TIER, "label": "same", "path": str(tmp_path)},
        ],
    }
    path = tmp_path / "plan.json"
    path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
    with pytest.raises(ParamError):
        pipeline.load_plan(path)


def test_reingest_is_idempotent(conn, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    """同一批文档连跑两次，块数与文档数都不许变（gate 2）。"""
    root = tmp_path / "corpus"
    long_para = "断点续传解决的是长任务被中断后要从断点继续的问题。\n"
    write_md(root / "a.md", f"第一段内容。\n{long_para * 200}")
    write_md(root / "sub" / "b.md", "第二段内容。\n" + "任务状态序列化是它的配套手段。\n" * 200)
    roots = [make_root("corpus", root)]

    first = pipeline.ingest(conn, 1, roots, min_bytes=100)
    after_first = store.counts(conn, 1)
    second = pipeline.ingest(conn, 1, roots, min_bytes=100)
    after_second = store.counts(conn, 1)

    assert len(first.ok) == 2 and len(second.ok) == 2
    assert after_first["documents"] == after_second["documents"] == 2
    assert after_first["chunks"] == after_second["chunks"] > 0
    assert after_second["orphan_chunks"] == 0
    assert first.ok[0].chunks == second.ok[0].chunks


def test_chunk_ids_are_stable_and_sequential(conn, tmp_path: Path) -> None:
    root = tmp_path / "corpus"
    body = "这是一条足够长的记录，用来验证块序号与偏移量。\n" * 120
    write_md(root / "a.md", body)
    pipeline.ingest(conn, 1, [make_root("corpus", root)], min_bytes=100)

    rows = conn.execute(
        "SELECT chunk_index, start_offset, end_offset, length(text) FROM document_chunks ORDER BY chunk_index"
    ).fetchall()
    assert [r[0] for r in rows] == list(range(len(rows)))
    # 偏移量必须落在原文范围内，且不倒退——引用回跳和阶段 6 的相邻块合并都靠它
    prev_end = -1
    for _idx, start, end, _ln in rows:
        assert 0 <= start < end <= len(body), (start, end)
        assert start >= prev_end - 200  # 允许重叠窗口，不允许大幅回退
        prev_end = end


def test_prune_removes_deleted_document(conn, tmp_path: Path) -> None:
    """TS 版 `scan` 不 prune，留下状态仍是 indexed 的幽灵行；Python 版必须能清掉。"""
    root = tmp_path / "corpus"
    write_md(root / "a.md", "留下来的文档。" * 200)
    gone = root / "b.md"
    write_md(gone, "会被删掉的文档。" * 200)
    roots = [make_root("corpus", root)]

    pipeline.ingest(conn, 1, roots, min_bytes=100, prune=True)
    assert store.counts(conn, 1)["documents"] == 2

    gone.unlink()
    summary = pipeline.ingest(conn, 1, roots, min_bytes=100, prune=True)
    counts = store.counts(conn, 1)
    assert summary.pruned == 1
    assert counts["documents"] == 1
    assert counts["orphan_chunks"] == 0, "删掉文档后它的块必须跟着走"


def test_unreadable_document_is_recorded_as_failed(conn, tmp_path: Path) -> None:
    """失败要落库并带上错误码：报表里那一行「为什么失败」要能事后查。"""
    root = tmp_path / "corpus"
    write_md(root / "a.md", "正常文档。" * 400)
    root.mkdir(parents=True, exist_ok=True)
    (root / "scan.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 3000)

    summary = pipeline.ingest(conn, 1, [make_root("corpus", root)], min_bytes=100)
    assert len(summary.ok) == 1
    assert len(summary.failed) == 1
    failed = summary.failed[0]
    assert failed.error_code == "AIB002"
    row = conn.execute("SELECT status, parse_error FROM documents WHERE rel_path LIKE '%scan.png'").fetchone()
    assert row is not None and row[0] == "failed" and "AIB002" in row[1]
    assert store.counts(conn, 1)["failed"] == 1


def test_gate2_reports_unknown_on_first_run(conn, tmp_path: Path) -> None:
    """首次运行只能说「未判定」。拿一次的数字和自己比就报通过，是假绿。"""
    root = tmp_path / "corpus"
    write_md(root / "a.md", "内容足够长的一段。" * 300)
    summary = pipeline.ingest(conn, 1, [make_root("corpus", root)], min_bytes=100)
    gates = pipeline.evaluate_gates(summary, None, (True, "跳过"))
    passed, detail = gates["gate2 重跑数字不变"]
    assert passed is False and "首次运行" in detail
    assert gates["gate1b 报表数与库里一致"][0] is True
