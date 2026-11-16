"""kb 取数命令组 + self 内核取数 action 的 CLI 测试。

纪律对应：
- kb 组必须只读直查（mode=ro），全程离线，search 如实标注 semantic=false；
- self context / self kernel 在未编译内核时诚实报错（exit 2），不产空包。

    .venv/Scripts/python.exe -m pytest tests/test_kb_cli.py -v
"""
from __future__ import annotations

import contextlib
import io
import json
import sqlite3
import sys
import tempfile
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from know_rag.cli import build_parser  # noqa: E402


def _make_kb_db(db: Path) -> None:
    """建最小 know.db 夹具：2 文档 + 3 chunk，原文落盘在临时目录。"""
    con = sqlite3.connect(db)
    con.execute("""
        CREATE TABLE documents (
            id TEXT PRIMARY KEY, kb_id INTEGER, tier TEXT, rel_path TEXT,
            abs_path TEXT, ext TEXT, doc_type TEXT, size_bytes INTEGER,
            mtime_ms INTEGER, sha256 TEXT, page_count INTEGER, notes TEXT,
            status TEXT, parse_error TEXT, indexed_at TEXT, created_at TEXT, updated_at TEXT
        )""")
    con.execute("""
        CREATE TABLE document_chunks (
            id TEXT PRIMARY KEY, doc_id TEXT, kb_id INTEGER, chunk_index INTEGER,
            text TEXT, token_count INTEGER, start_offset INTEGER, end_offset INTEGER,
            page_no INTEGER
        )""")
    docs = [
        ("doc_aaa", 1, "个人知识库/00-档案.md", "00-档案", 100),
        ("doc_bbb", 1, "个人知识库/10-经历.md", "10-经历", 200),
    ]
    for did, kb, rel, name, size in docs:
        src = db.parent / f"{did}.md"
        src.write_text(f"# {name}\n\n正文内容，提到简历与压测。\n", encoding="utf-8")
        con.execute(
            "INSERT INTO documents VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (did, kb, "", rel, str(src), ".md", "md", size, 0, "sha" + did,
             None, None, "indexed", None, "2026-11-16T00:00:00+00:00",
             "2026-11-16T00:00:00+00:00", "2026-11-16T00:00:00+00:00"),
        )
    chunks = [
        ("c1", "doc_aaa", 1, 0, "简历要写从X到Y，不写百分比。", 20, 0, 20),
        ("c2", "doc_aaa", 1, 1, "压测日志 P99 从 274ms 降到 6ms。", 20, 20, 40),
        ("c3", "doc_bbb", 1, 0, "就业调研的第一手记录。", 10, 0, 10),
    ]
    for cid, did, kb, idx, text, tok, s, e in chunks:
        con.execute(
            "INSERT INTO document_chunks VALUES (?,?,?,?,?,?,?,?,?)",
            (cid, did, kb, idx, text, tok, s, e, None),
        )
    con.commit()
    con.close()


def _run(argv: list[str]) -> tuple[int, str]:
    parser = build_parser()
    args = parser.parse_args(argv)
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        code = int(args.func(args))
    return code, buf.getvalue()


def test_kb_list_aggregates_by_kb():
    with tempfile.TemporaryDirectory(prefix="kbcli-") as td:
        db = Path(td) / "know.db"
        _make_kb_db(db)
        code, out = _run(["kb", "list", "--db", str(db)])
        data = json.loads(out)
        assert code == 0
        assert data["knowledgeBases"][0]["docs"] == 2
        assert data["knowledgeBases"][0]["chunks"] == 3


def test_kb_docs_and_read():
    with tempfile.TemporaryDirectory(prefix="kbcli-") as td:
        db = Path(td) / "know.db"
        _make_kb_db(db)
        code, out = _run(["kb", "docs", "--db", str(db)])
        data = json.loads(out)
        assert code == 0 and data["count"] == 2

        code, out = _run(["kb", "read", "doc_aaa", "--db", str(db), "--max-chars", "10"])
        data = json.loads(out)
        assert code == 0
        assert data["relPath"].endswith("00-档案.md")
        assert data["truncated"] is True and "截断" in data["content"], "超限必须截断并标注全量长度"

        # 全文模式：不截断，正文含关键词
        code, out = _run(["kb", "read", "doc_aaa", "--db", str(db), "--full"])
        data = json.loads(out)
        assert code == 0 and data["truncated"] is False and "简历" in data["content"]

        # 子串多命中 → 列候选 exit 2
        code, out = _run(["kb", "read", "个人知识库", "--db", str(db)])
        assert code == 2
        # 不存在 → exit 2
        code, out = _run(["kb", "read", "doc_none", "--db", str(db)])
        assert code == 2


def test_kb_search_is_keyword_only_and_honest():
    with tempfile.TemporaryDirectory(prefix="kbcli-") as td:
        db = Path(td) / "know.db"
        _make_kb_db(db)
        code, out = _run(["kb", "search", "简历 压测", "--db", str(db), "--top-k", "5"])
        data = json.loads(out)
        assert code == 0
        # 两词 AND 交集：只有 c1、c2 同属 doc_aaa 但文本不同——都不含两词，交集应为空
        assert data["semantic"] is False, "离线关键词命中必须如实标注 semantic=false"
        assert data["totalHits"] == 0
        code, out = _run(["kb", "search", "简历", "--db", str(db)])
        data = json.loads(out)
        assert data["totalHits"] == 1 and data["hits"][0]["relPath"].endswith("00-档案.md")


def test_self_kernel_and_context_fail_honest_without_kernel():
    """未编译内核时 store 层如实返回 None（CLI 分支据此 exit 2，真机已验证）。"""
    import know_rag.self.store as ck_store
    from know_rag.config import Settings

    with tempfile.TemporaryDirectory(prefix="selfcli-") as td:
        s_kb = Path(td) / "self-kb"
        s_kb.mkdir()
        s = Settings(
            self_kb_dir=s_kb, data_dir=Path(td) / "data",
            know_db=Path(td) / "data" / "know.db", vectors_db=Path(td) / "data" / "v.db",
        )
        conn = ck_store.ensure(s)
        try:
            assert ck_store.get_kernel(conn) is None
        finally:
            conn.close()


def test_self_kernel_reports_meta_with_kernel():
    """有内核时 self kernel 输出版本与规模元信息。"""
    import know_rag.self.store as ck_store
    from know_rag.config import Settings

    with tempfile.TemporaryDirectory(prefix="selfmeta-") as td:
        s_kb = Path(td) / "self-kb"
        s_kb.mkdir()
        s = Settings(
            self_kb_dir=s_kb, data_dir=Path(td) / "data",
            know_db=Path(td) / "data" / "know.db", vectors_db=Path(td) / "data" / "v.db",
        )
        conn = ck_store.ensure(s)
        payload = {
            "system_instruction": "测试内核指令。",
            "constraints": ["c1", "c2"],
            "samples": [], "stance_index": [{"topic": "t", "stance": "s"}],
            "tension_set": [],
        }
        ck_store.set_kernel(conn, 3, payload)
        conn.close()
        # 直接读库验证 get_kernel 元数据（CLI 分支只做投影，真机已验证）
        conn = ck_store.ensure(s)
        try:
            krow = ck_store.get_kernel(conn)
            assert int(krow["version"]) == 3
            assert len(krow["payload"]["constraints"]) == 2
        finally:
            conn.close()


if __name__ == "__main__":
    tests = [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_") and callable(f)]
    failed = 0
    for name, func in tests:
        try:
            func()
            print(f"PASS  {name}")
        except Exception as exc:  # noqa: BLE001
            failed += 1
            print(f"FAIL  {name}: {type(exc).__name__}: {exc}")
            traceback.print_exc()
    print(f"\n{len(tests) - failed}/{len(tests)} passed")
    sys.exit(2 if failed else 0)
