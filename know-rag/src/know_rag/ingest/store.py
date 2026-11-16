"""摄取的落库层：SQLite 里的 documents / document_chunks 两张表。

为什么不直接用 sqlite-vec：向量是阶段 2 的事，而且 vec0 虚拟表的 `FLOAT[1024]` 写进 DDL
就是不可回退决策（维度变了只能 DROP 重建）。阶段 1 把「文本与元数据」和「向量」分开，
关系表用普通 sqlite，向量表另库另表——TS 版就是这么分的（`knowledge.db` + `vectors.db`），
这个分离在 Python 版要保留，因为它同时解决了「重索引不用重跑解析」。

schema 关键约束：
- `documents.id` 由 (kb_id, rel_path) 派生，内容变化不改 id：引用回跳、聊天历史里存的
  docId 才不会因为重新摄取而失效。
- `(kb_id, rel_path)` 唯一：幂等靠它，第二次摄取同一篇是 UPSERT 而不是插新行。
- `document_chunks.doc_id` 外键 + `ON DELETE CASCADE`：删一篇文档不可能留下孤儿块。
  TS 版的 `scan` 不 prune，幽灵行会永久留着（实测 document 行数 32 > 真实 md 31），
  Python 版把 prune 做成摄取的一部分：`store.delete_absent`，由 `pipeline.ingest(prune=True)` 调。
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

# 2：阶段 6 卡 16 加了 memories 表（长期记忆的文本侧；向量在 vectors.db 的 vec_personal）。
# _DDL 全是 IF NOT EXISTS，存量库再跑一次 init_db 即补上新表——但 ingest_meta 里的
# schema_version 行只在首次 init 写入，存量库读出来还是 1，查版本别拿它当唯一依据。
SCHEMA_VERSION = 2

_DDL = """
CREATE TABLE IF NOT EXISTS documents (
    id           TEXT PRIMARY KEY,
    kb_id        INTEGER NOT NULL,
    tier         TEXT NOT NULL,
    rel_path     TEXT NOT NULL,
    abs_path     TEXT NOT NULL,
    ext          TEXT NOT NULL,
    doc_type     TEXT NOT NULL,
    size_bytes   INTEGER NOT NULL,
    mtime_ms     REAL NOT NULL,
    sha256       TEXT NOT NULL,
    page_count   INTEGER,
    notes        TEXT NOT NULL DEFAULT '[]',
    status       TEXT NOT NULL,
    parse_error  TEXT,
    indexed_at   TEXT,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    UNIQUE (kb_id, rel_path)
);

CREATE TABLE IF NOT EXISTS document_chunks (
    id           TEXT PRIMARY KEY,
    doc_id       TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    kb_id        INTEGER NOT NULL,
    chunk_index  INTEGER NOT NULL,
    text         TEXT NOT NULL,
    token_count  INTEGER NOT NULL,
    start_offset INTEGER NOT NULL,
    end_offset   INTEGER NOT NULL,
    page_no      INTEGER
);

CREATE INDEX IF NOT EXISTS idx_chunks_doc ON document_chunks(doc_id, chunk_index);
CREATE INDEX IF NOT EXISTS idx_docs_kb ON documents(kb_id, status);

CREATE TABLE IF NOT EXISTS ingest_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memories (
    id         TEXT PRIMARY KEY,
    kb_id      INTEGER NOT NULL,
    kind       TEXT NOT NULL DEFAULT 'fact',
    text       TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memories_kb ON memories(kb_id, created_at);
"""


@dataclass
class DocumentRow:
    id: str
    kb_id: int
    tier: str
    rel_path: str
    abs_path: str
    ext: str
    doc_type: str
    size_bytes: int
    mtime_ms: float
    sha256: str
    page_count: int | None
    notes: str
    status: str
    parse_error: str | None


@dataclass
class ChunkRow:
    id: str
    doc_id: str
    kb_id: int
    chunk_index: int
    text: str
    token_count: int
    start_offset: int
    end_offset: int
    page_no: int | None


def connect(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path))
    # 外键默认关闭，必须显式开：ON DELETE CASCADE 关着就是普通表，孤儿块不会被拦。
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    return conn


def init_db(conn: sqlite3.Connection) -> None:
    conn.executescript(_DDL)
    row = conn.execute("SELECT value FROM ingest_meta WHERE key='schema_version'").fetchone()
    if row is None:
        conn.execute(
            "INSERT INTO ingest_meta(key, value) VALUES('schema_version', ?)",
            (str(SCHEMA_VERSION),),
        )
    conn.commit()


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def get_meta(conn: sqlite3.Connection, key: str) -> str | None:
    """读 ingest_meta。没有这一行返回 None，由调用方决定缺省行为——
    「首次运行没有快照」和「快照是空串」是两个事实，不能在底层合并。"""
    row = conn.execute("SELECT value FROM ingest_meta WHERE key = ?", (key,)).fetchone()
    return None if row is None else str(row[0])


def set_meta(conn: sqlite3.Connection, key: str, value: str) -> None:
    """写 ingest_meta。UPSERT 而不是 INSERT：快照每次摄取都要刷新。"""
    conn.execute(
        "INSERT INTO ingest_meta (key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, value),
    )


def upsert_document(conn: sqlite3.Connection, doc: DocumentRow) -> None:
    """同 (kb_id, rel_path) 再摄取 = 更新，不新增行（幂等的根基）。"""
    ts = now_iso()
    conn.execute(
        """
        INSERT INTO documents (id, kb_id, tier, rel_path, abs_path, ext, doc_type,
                               size_bytes, mtime_ms, sha256, page_count, notes,
                               status, parse_error, indexed_at, created_at, updated_at)
        VALUES (:id, :kb_id, :tier, :rel_path, :abs_path, :ext, :doc_type,
                :size_bytes, :mtime_ms, :sha256, :page_count, :notes,
                :status, :parse_error, :indexed_at, :created_at, :updated_at)
        ON CONFLICT(kb_id, rel_path) DO UPDATE SET
            tier=excluded.tier, abs_path=excluded.abs_path, ext=excluded.ext,
            doc_type=excluded.doc_type, size_bytes=excluded.size_bytes,
            mtime_ms=excluded.mtime_ms, sha256=excluded.sha256,
            page_count=excluded.page_count, notes=excluded.notes,
            status=excluded.status, parse_error=excluded.parse_error,
            indexed_at=excluded.indexed_at, updated_at=excluded.updated_at
        """,
        {**doc.__dict__, "created_at": ts, "updated_at": ts, "indexed_at": ts},
    )


def replace_chunks(conn: sqlite3.Connection, doc_id: str, chunks: list[ChunkRow]) -> int:
    """先删这篇的旧块再写新块。

    这个顺序就是幂等的全部秘密：TS 版 `ChunkService.chunkDocument` 也是
    `deleteByDocId` 再 `bulkCreate`（ChunkService.ts:52-56）。反过来做（先写后删）
    在崩溃时会留下两套块，第二次跑的数字就对不上了。
    """
    conn.execute("DELETE FROM document_chunks WHERE doc_id = ?", (doc_id,))
    if chunks:
        conn.executemany(
            """
            INSERT INTO document_chunks (id, doc_id, kb_id, chunk_index, text,
                                         token_count, start_offset, end_offset, page_no)
            VALUES (:id, :doc_id, :kb_id, :chunk_index, :text,
                    :token_count, :start_offset, :end_offset, :page_no)
            """,
            [c.__dict__ for c in chunks],
        )
    return len(chunks)


def mark_failed(conn: sqlite3.Connection, doc: DocumentRow) -> None:
    """失败也要落库：报表里那一行「为什么失败」要能事后查，而不是只在这次 stdout 里出现过。"""
    conn.execute(
        """
        INSERT INTO documents (id, kb_id, tier, rel_path, abs_path, ext, doc_type,
                               size_bytes, mtime_ms, sha256, page_count, notes,
                               status, parse_error, indexed_at, created_at, updated_at)
        VALUES (:id, :kb_id, :tier, :rel_path, :abs_path, :ext, :doc_type,
                :size_bytes, :mtime_ms, :sha256, :page_count, '[]',
                :status, :parse_error, NULL, :ts, :ts)
        ON CONFLICT(kb_id, rel_path) DO UPDATE SET
            status=excluded.status, parse_error=excluded.parse_error,
            size_bytes=excluded.size_bytes, mtime_ms=excluded.mtime_ms,
            sha256=excluded.sha256, updated_at=excluded.updated_at
        """,
        {**doc.__dict__, "ts": now_iso()},
    )


def delete_absent(conn: sqlite3.Connection, kb_id: int, keep_rel_paths: set[str]) -> int:
    """prune：目录里已经不存在的文件，把它的 document 行连同块一起删。

    TS 版的缺陷是 scan 不 prune（实测留下 1 行 `_backup` 幽灵，状态仍写着 indexed），
    于是「document 行数」永远不能当篇数用。这里显式补上，返回值进报表。
    """
    rows = conn.execute(
        "SELECT id, rel_path FROM documents WHERE kb_id = ?", (kb_id,)
    ).fetchall()
    stale = [rid for rid, rel in rows if rel not in keep_rel_paths]
    for rid in stale:
        # 块靠 ON DELETE CASCADE 一起走；这里再显式删一次，是为了在没开外键的老库上也不留孤儿。
        conn.execute("DELETE FROM document_chunks WHERE doc_id = ?", (rid,))
        conn.execute("DELETE FROM documents WHERE id = ?", (rid,))
    return len(stale)


def counts(conn: sqlite3.Connection, kb_id: int) -> dict[str, int]:
    docs = conn.execute("SELECT COUNT(*) FROM documents WHERE kb_id=?", (kb_id,)).fetchone()[0]
    chunks = conn.execute(
        "SELECT COUNT(*) FROM document_chunks WHERE kb_id=?", (kb_id,)
    ).fetchone()[0]
    orphans = conn.execute(
        """SELECT COUNT(*) FROM document_chunks c
           WHERE c.doc_id NOT IN (SELECT id FROM documents)"""
    ).fetchone()[0]
    indexed = conn.execute(
        "SELECT COUNT(*) FROM documents WHERE kb_id=? AND status='indexed'", (kb_id,)
    ).fetchone()[0]
    failed = conn.execute(
        "SELECT COUNT(*) FROM documents WHERE kb_id=? AND status='failed'", (kb_id,)
    ).fetchone()[0]
    return {
        "documents": int(docs),
        "indexed": int(indexed),
        "failed": int(failed),
        "chunks": int(chunks),
        "orphan_chunks": int(orphans),
    }
