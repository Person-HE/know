"""向量存储层：SQLite + sqlite-vec（vec0 虚拟表）。

为什么向量和文本分两个库文件（`data/know.db` 存文本与元数据，`data/vectors.db` 存向量）：
重嵌入是这一层最常见的操作（换模型、改维度、批量补跑），它不该碰文本表；
分开之后「重建索引」= 删一个文件重跑 `know-rag embed`，解析结果与原样保留。
代价是一次 KNN 之后要回 know.db 取正文，所以本类的 `knn` 内部就是两步：
先向量库出 (chunk_id, distance)，再文本库按 id 批量取正文与偏移。
写成一条跨库 JOIN 也能跑（ATTACH 之后 vec0 可以参与 JOIN），但那样错误信息会很难归因，
扩展加载、只读连接、两个文件的锁各占一类失败——分两步换来的是可定位。

vec0 的三个约定，全部是本机 v0.1.9 实测出来的，不是抄文档：
1. 维度写进 DDL 字面量（`FLOAT[1024]`），SQLite 不支持 ALTER 虚拟表列定义，
   维度变了只能 DROP 重建 → 所以有 `ensure_ready()` 这条启动期硬校验，不许静默。
2. 元数据列里的 INTEGER **不能为 NULL**（可空的 `page_no` 因此被挡在向量表外，
   留在 know.db 的 document_chunks 里）。塞进去会当场报错，不是慢，是报错。
3. v0.1.9 **不支持** `PARTITION BY`（实测 `Unknown table option: partition`），
   但 `AND kb_id = ?` 会**下推**进 ANN：实测 k=1 + kb_id=2 返回的是 kb2 的块，
   而不是全局最近的那条。所以每库 top-k 是精确的，不需要「过采样再过滤」。
   这条如果被当成通用能力写进简历会被问倒——它是版本相关行为，升级要重跑那条测试。

分数口径：`score = cosine_from_l2(distance)`，即 `1 - d²/2`。前提是存进去的向量已归一化，
这条前提由 `embedding/normalize.py` + `OllamaEmbedder` 在写入端和查询端同一处保证。
"""

from __future__ import annotations

import hashlib
import re
import sqlite3
from pathlib import Path
from typing import cast

import sqlite_vec
import structlog

from know_rag.domain.types import Hit, Source
from know_rag.embedding.normalize import cosine_from_l2
from know_rag.errors import ErrorCode, ExternalFailureError

log = structlog.get_logger("store.vec")

# source 与表名同源：Hit.source 直接就是向量表名，省掉一层映射表——
# 但 "bm25" 是词法召回的来源标记，它没有向量，进向量层之前就该被 engine 拦掉。
_VECTOR_TABLES: tuple[str, ...] = ("vec_chunks", "vec_personal")

# 一条 INSERT 最多带多少参数、一条 IN 子句最多多少个占位符：SQLite 编译期默认上限 999，
# 取 400 是给 SQL 文本留余量，也避免 7697 个 id 拼成一条巨句。
_IN_CHUNK = 400

_DIM_RE = re.compile(r"float\s*\[\s*(\d+)\s*\]", re.IGNORECASE)


def connect(vectors_db: Path) -> sqlite3.Connection:
    """打开向量库连接并加载 sqlite-vec 扩展。

    这里刻意不用 `conn.load_extension("vec")`：本机实测报「找不到指定的模块」
    （Windows 下 sqlite3 会按自己的规则拼 .dll 路径，找不到 site-packages 里那个）。
    随包分发的 `sqlite_vec.load(conn)` 知道正确路径，这一句是唯一可靠入口。
    """
    vectors_db.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(vectors_db))
    try:
        conn.enable_load_extension(True)
        sqlite_vec.load(conn)
        conn.enable_load_extension(False)
        version = conn.execute("SELECT vec_version()").fetchone()[0]
    except (sqlite3.Error, AttributeError) as exc:
        raise ExternalFailureError(
            ErrorCode.AIF003,
            "向量库不可用：sqlite-vec 扩展加载失败",
            {"db": str(vectors_db), "cause": type(exc).__name__, "message": str(exc)},
        ) from exc
    conn.execute("PRAGMA journal_mode = WAL")
    log.info("vec.connected", db=str(vectors_db), vec_version=str(version))
    return conn


def _ddl(table: str, dim: int) -> str:
    """两张表的 DDL。

    vec_chunks 多带一个 `text_sha`：写入端的正文指纹。
    增量嵌入靠它判断「这块内容变了没有」，不然 chunk_id 不变就永远不会重嵌，
    re-ingest 之后向量与文本会悄悄错位——那是比慢更要命的失败。
    """
    if table == "vec_chunks":
        return (
            f"CREATE VIRTUAL TABLE IF NOT EXISTS vec_chunks USING vec0(\n"
            f"    chunk_id  TEXT PRIMARY KEY,\n"
            f"    doc_id    TEXT NOT NULL,\n"
            f"    kb_id     INTEGER NOT NULL,\n"
            f"    text_sha  TEXT NOT NULL,\n"
            f"    embedding FLOAT[{dim}]\n"
            f")"
        )
    if table == "vec_personal":
        return (
            f"CREATE VIRTUAL TABLE IF NOT EXISTS vec_personal USING vec0(\n"
            f"    memory_id TEXT PRIMARY KEY,\n"
            f"    kb_id     INTEGER NOT NULL,\n"
            f"    embedding FLOAT[{dim}]\n"
            f")"
        )
    raise ValueError(f"未知向量表: {table}")


def declared_dim(conn: sqlite3.Connection, table: str = "vec_chunks") -> int | None:
    """从 DDL 字面量里读回声明维度，而不是从我自己写的 meta 表里读。

    理由：meta 表会和 DDL 漂移（改了表忘了改 meta 就永远校验不到真东西）。
    vec0 的 `sql` 列里存的就是建表语句，维度只在那儿有一份真相。
    """
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name = ?", (table,)
    ).fetchone()
    if row is None or row[0] is None:
        return None
    match = _DIM_RE.search(str(row[0]))
    return None if match is None else int(match.group(1))


def init_vec_db(conn: sqlite3.Connection, dim: int, *, drop_rebuild: bool = False) -> None:
    """建表；可选先 DROP 重建（维度变更的唯一出路）。

    维度不一致时**不在这里**静默重建：调用方（`know-rag embed`）拿到
    `ensure_ready` 抛的错误后，由用户显式加 `--rebuild`。
    自动删掉 7697 条向量是一次破坏性操作，它不该是某个默认分支的后果。
    """
    if drop_rebuild:
        for table in _VECTOR_TABLES:
            conn.execute(f"DROP TABLE IF EXISTS {table}")
        conn.commit()
        log.warn("vec.dropped", tables=list(_VECTOR_TABLES))
    for table in _VECTOR_TABLES:
        conn.execute(_ddl(table, dim))
    conn.commit()
    got = declared_dim(conn, "vec_chunks")
    if got != dim:
        raise ExternalFailureError(
            ErrorCode.AIF006,
            "向量表声明维度与预期不一致",
            {"table": "vec_chunks", "declared": got, "expected": dim},
        )


class DimensionDriftError(ExternalFailureError):
    """表已存在但维度与模型实测不符。不可回退项，只能重建。"""


def ensure_ready(conn: sqlite3.Connection, dim: int) -> None:
    """启动期硬校验（执行手册 03 阶段 2 gate 5：不许静默）。

    表不存在 → 交给调用方去 init（空库不算漂移）。
    表在、维度不符 → 抛错并打印重建命令。这里给命令而不是只给数字，是因为
    重建是两步（DROP + 重嵌入），少写一步用户就会以为加个参数就行。
    """
    got = declared_dim(conn, "vec_chunks")
    if got is None:
        return
    if got != dim:
        raise DimensionDriftError(
            ErrorCode.AIF006,
            "向量表维度与嵌入模型不一致，必须重建后才能检索",
            {
                "declared": got,
                "expected": dim,
                "rebuild_cmd": "uv run know-rag embed --rebuild",
            },
        )


def _pack(vec: list[float]) -> bytes:
    return cast(bytes, sqlite_vec.serialize_float32(vec))


class SqliteVecStore:
    """`domain/ports.py::VectorStore` 的 SQLite 实现。

    两个连接分开传进来：本类不拥有它们的生杀（CLI 与测试负责关），
    这样同一进程里 embed 与 probe 可以复用同一个 know.db 只读连接。
    """

    def __init__(
        self,
        vectors: sqlite3.Connection,
        know: sqlite3.Connection | None,
        *,
        dim: int,
    ) -> None:
        self._v = vectors
        self._know = know
        self._dim = dim

    # ── 端口方法 ────────────────────────────────────────────────────────
    def declared_dim(self) -> int | None:
        return declared_dim(self._v, "vec_chunks")

    def upsert(self, hits: list[Hit], vectors: list[list[float]]) -> int:
        if len(hits) != len(vectors):
            raise ValueError(f"hits/vectors 数量不一致: {len(hits)} vs {len(vectors)}")
        if not hits:
            return 0
        source = hits[0].source
        if source not in _VECTOR_TABLES:
            raise ValueError(f"source={source!r} 没有向量表（词法召回的命中不该进向量层）")
        if any(h.source != source for h in hits):
            raise ValueError("一次 upsert 只允许写一张表，混合 source 请分别调用")
        for i, vec in enumerate(vectors):
            if len(vec) != self._dim:
                raise ExternalFailureError(
                    ErrorCode.AIF006,
                    "待写入向量维度与表声明不一致",
                    {"index": i, "got": len(vec), "expected": self._dim, "table": source},
                )
        ids = [h.chunk_id for h in hits]
        self._delete_ids(source, ids)
        args: list[tuple[object, ...]]
        if source == "vec_chunks":
            sql = (
                "INSERT INTO vec_chunks(chunk_id, doc_id, kb_id, text_sha, embedding)"
                " VALUES (?, ?, ?, ?, ?)"
            )
            args = [
                (h.chunk_id, h.doc_id, int(h.kb_id), _text_sha(h.text), _pack(v))
                for h, v in zip(hits, vectors, strict=True)
            ]
        else:
            sql = "INSERT INTO vec_personal(memory_id, kb_id, embedding) VALUES (?, ?, ?)"
            args = [
                (h.chunk_id, int(h.kb_id), _pack(v)) for h, v in zip(hits, vectors, strict=True)
            ]
        self._v.executemany(sql, args)
        self._v.commit()
        return len(args)

    def knn(
        self,
        query_vector: list[float],
        kb_id: int,
        k: int,
        *,
        source: Source = "vec_chunks",
    ) -> list[Hit]:
        """KNN 取回 top-k，分数由 L2 距离换算成余弦。

        两个 v0.1.9 实测出来的约束，直接决定了这里的写法：

        1. **不允许 `ORDER BY distance, chunk_id`**（报
           `Only a single 'ORDER BY distance' clause is allowed on vec0 KNN queries`）。
           所以全序只能在 Python 里补：`(distance, chunk_id)` 排序。
           不做这件事的后果是 gate 2（同 query 连跑两次 top-k 逐条一致）会偶发红——
           距离相等时（float32 舍入完全可能造成）SQLite 不保证返回顺序。

        2. 光排序还不够：如果第 k 名和第 k+1 名距离相等，DB 自己决定谁进前 k，
           集合本身就会漂。所以**多取一条**（`k + 1`）再在 Python 里按全序裁到 k。
           这样边界并列时由 chunk_id 定胜负，集合与顺序都是可复现的。
           残余风险：3 条以上同时并列且跨越 k 边界时仍可能漂——记在 06 的已知限制里，
           真撞上再改成多取 `k + 并列窗口`。实测 7697 条 1024 维里没出现过。
        """
        if source not in _VECTOR_TABLES:
            raise ValueError(f"source={source!r} 没有向量表")
        if len(query_vector) != self._dim:
            raise ExternalFailureError(
                ErrorCode.AIF006,
                "查询向量维度与表声明不一致",
                {"got": len(query_vector), "expected": self._dim, "table": source},
            )
        # v0.1.9 实测：kb_id 谓词会下推进 ANN，所以直接要 k+1 条就是该库的 k+1 条。
        k_fetch = k + 1
        if source == "vec_chunks":
            sql = (
                "SELECT chunk_id, doc_id, kb_id, distance FROM vec_chunks"
                " WHERE embedding MATCH ? AND k = ? AND kb_id = ?"
                " ORDER BY distance"
            )
            raw = self._v.execute(sql, (_pack(query_vector), k_fetch, int(kb_id))).fetchall()
            found = [(str(r[0]), str(r[1]), int(r[2]), float(r[3])) for r in raw]
        else:
            sql = (
                "SELECT memory_id, kb_id, distance FROM vec_personal"
                " WHERE embedding MATCH ? AND k = ? AND kb_id = ?"
                " ORDER BY distance"
            )
            raw = self._v.execute(sql, (_pack(query_vector), k_fetch, int(kb_id))).fetchall()
            found = [(str(r[0]), "", int(r[1]), float(r[2])) for r in raw]
        found.sort(key=lambda t: (t[3], t[0]))
        found = found[:k]
        texts = self._fetch_text([cid for cid, *_ in found]) if source == "vec_chunks" else {}
        hits: list[Hit] = []
        for cid, doc_id, row_kb, dist in found:
            meta = texts.get(cid, {})
            hits.append(
                Hit(
                    chunk_id=cid,
                    doc_id=doc_id or str(meta.get("doc_id", "")),
                    kb_id=row_kb,
                    text=str(meta.get("text", "")),
                    score=cosine_from_l2(dist),
                    source=source,
                    start_offset=int(meta.get("start_offset") or 0),
                    end_offset=int(meta.get("end_offset") or 0),
                    page_no=int(meta["page_no"]) if meta.get("page_no") is not None else None,
                )
            )
        return hits

    def delete_by_doc(self, doc_id: str) -> int:
        """文档被 prune 或重切块时清掉它的向量。vec_personal 不按 doc_id 组织，跳过。"""
        cur = self._v.execute("DELETE FROM vec_chunks WHERE doc_id = ?", (doc_id,))
        self._v.commit()
        return int(cur.rowcount or 0)

    # ── 本实现特有的辅助方法（CLI/测试用，业务码不该依赖）────────────────
    def indexed_shas(self) -> dict[str, str]:
        """已入库的 chunk_id → 正文指纹。增量嵌入用它算差集。"""
        return {
            str(r[0]): str(r[1])
            for r in self._v.execute("SELECT chunk_id, text_sha FROM vec_chunks").fetchall()
        }

    def count(self, source: Source = "vec_chunks") -> int:
        if source not in _VECTOR_TABLES:
            raise ValueError(f"source={source!r} 没有向量表")
        row = self._v.execute(f"SELECT COUNT(*) FROM {source}").fetchone()
        return int(row[0]) if row is not None else 0

    def delete_memories(self, memory_ids: list[str]) -> int:
        """按 memory_id 删长期记忆向量（卡 16 的遗忘路径）。

        刻意只对 vec_personal 开放、不进 VectorStore 端口：文档块的向量归文档生命周期
        管（delete_by_doc），业务码若能单删块向量，就会造出「know.db 文本还在、
        vectors.db 向量没了」的分裂态。长期记忆没有文档层兜着，才需要这条直删。
        """
        removed = self._delete_ids("vec_personal", memory_ids)
        self._v.commit()
        return removed

    # ── 内部 ────────────────────────────────────────────────────────────
    def _delete_ids(self, source: str, ids: list[str]) -> int:
        key = "chunk_id" if source == "vec_chunks" else "memory_id"
        removed = 0
        for i in range(0, len(ids), _IN_CHUNK):
            part = ids[i : i + _IN_CHUNK]
            marks = ",".join("?" * len(part))
            cur = self._v.execute(f"DELETE FROM {source} WHERE {key} IN ({marks})", part)
            removed += int(cur.rowcount or 0)
        return removed

    def _fetch_text(self, ids: list[str]) -> dict[str, dict[str, int | str | None]]:
        """回 know.db 取正文与偏移。向量表刻意不存正文，避免一份文本两处存、改一处漏一处。"""
        if self._know is None or not ids:
            return {}
        out: dict[str, dict[str, int | str | None]] = {}
        cols = "id, doc_id, text, start_offset, end_offset, page_no"
        for i in range(0, len(ids), _IN_CHUNK):
            part = ids[i : i + _IN_CHUNK]
            marks = ",".join("?" * len(part))
            for r in self._know.execute(
                f"SELECT {cols} FROM document_chunks WHERE id IN ({marks})", part
            ).fetchall():
                out[str(r[0])] = {
                    "doc_id": str(r[1]),
                    "text": str(r[2]),
                    "start_offset": int(r[3] or 0),
                    "end_offset": int(r[4] or 0),
                    "page_no": r[5],
                }
        missing = [cid for cid in ids if cid not in out]
        if missing:
            log.warn(
                "vec.text_missing",
                count=len(missing),
                sample=missing[:3],
                hint="向量比文本新：跑一次 know-rag ingest 再 embed --rebuild",
            )
        return out


def _text_sha(text: str) -> str:
    """正文指纹（截 16 位）。增量嵌入的判据：id 相同但指纹不同 = 内容改过，必须重嵌。"""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]
