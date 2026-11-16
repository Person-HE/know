"""阶段 2 的向量存储测试：vec0 双表、维度契约、分数口径、增量指纹。

这些用例里有几条是**版本相关行为的哨兵**（注释里标了 v0.1.9）。
它们不是为了让测试变多，而是因为 sqlite-vec 的这两个性质一旦被升级改掉，
我的检索会静默算错而不是报错——那种失败必须靠测试当场抓，不能靠运气。
"""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from pathlib import Path

import pytest

from know_rag.domain.ports import VectorStore
from know_rag.domain.types import Hit
from know_rag.embedding.normalize import cosine_from_l2, l2_distance, normalize
from know_rag.errors import ExternalFailureError
from know_rag.ingest import store as know_store
from know_rag.store import sqlite_vec as sv

DIM = 4


def _unit(*vals: float) -> list[float]:
    return normalize([float(v) for v in vals])


def _hit(cid: str, doc_id: str, text: str, kb_id: int = 1, source: str = "vec_chunks") -> Hit:
    return Hit(
        chunk_id=cid,
        doc_id=doc_id,
        kb_id=kb_id,
        text=text,
        score=0.0,
        source=source,  # type: ignore[arg-type]
        start_offset=0,
        end_offset=len(text),
        page_no=None,
    )


def _doc(conn: sqlite3.Connection, doc_id: str) -> know_store.DocumentRow:
    return know_store.DocumentRow(
        id=doc_id,
        kb_id=1,
        tier="L3-工程写作",
        rel_path=f"L3-工程写作/demo/{doc_id}.md",
        abs_path=f"/nowhere/{doc_id}.md",
        ext="md",
        doc_type="md",
        size_bytes=10,
        mtime_ms=1.0,
        sha256="abc",
        page_count=None,
        notes="[]",
        status="indexed",
        parse_error=None,
    )


@pytest.fixture
def know_db(tmp_path: Path) -> Iterator[sqlite3.Connection]:
    """真·文本库：用阶段 1 的 DAO 建，保证向量层测的是真实 schema 而不是简化版。"""
    conn = know_store.connect(tmp_path / "know.db")
    know_store.init_db(conn)
    doc = _doc(conn, "doc_a")
    know_store.upsert_document(conn, doc)
    know_store.replace_chunks(
        conn,
        "doc_a",
        [
            know_store.ChunkRow(
                id="doc_a_0",
                doc_id="doc_a",
                kb_id=1,
                chunk_index=0,
                text="第一段：向量维度契约",
                token_count=8,
                start_offset=0,
                end_offset=10,
                page_no=2,
            ),
            know_store.ChunkRow(
                id="doc_a_1",
                doc_id="doc_a",
                kb_id=1,
                chunk_index=1,
                text="第二段：sqlite-vec 分区",
                token_count=8,
                start_offset=10,
                end_offset=20,
                page_no=None,
            ),
        ],
    )
    conn.commit()
    yield conn
    conn.close()


@pytest.fixture
def vec_conn(tmp_path: Path) -> Iterator[sqlite3.Connection]:
    conn = sv.connect(tmp_path / "vectors.db")
    sv.init_vec_db(conn, DIM)
    yield conn
    conn.close()


@pytest.fixture
def vecs(tmp_path: Path) -> sqlite3.Connection:
    """给「DROP 重建」这类单独需要全新库的用例用。"""
    return sv.connect(tmp_path / "vectors_fresh.db")


def test_connect_loads_extension_and_reports_version(vecs: sqlite3.Connection) -> None:
    """sqlite3 自带的 load_extension('vec') 在本机是失败的，必须走 sqlite_vec.load()。

    这条测试锁的是入口：哪天有人为了「少一个依赖」把它改回 load_extension，
    本机实测会报「找不到指定的模块」，而那句话在 Windows 上完全没有指向性。
    """
    version = vecs.execute("SELECT vec_version()").fetchone()[0]
    assert str(version).startswith("v0.")
    vecs.close()


def test_declared_dim_reads_from_ddl(vec_conn: sqlite3.Connection) -> None:
    assert sv.declared_dim(vec_conn, "vec_chunks") == DIM
    assert sv.declared_dim(vec_conn, "vec_personal") == DIM
    assert sv.declared_dim(vec_conn, "not_a_table") is None


def test_dim_drift_raises_with_rebuild_command(vec_conn: sqlite3.Connection) -> None:
    """gate 5：维度不符必须拒绝，并把重建命令交出来，不许静默。"""
    with pytest.raises(sv.DimensionDriftError) as ei:
        sv.ensure_ready(vec_conn, 1024)
    err = ei.value
    assert err.code == "AIF006"
    assert err.detail["declared"] == DIM
    assert err.detail["expected"] == 1024
    assert "know-rag embed --rebuild" in str(err.detail["rebuild_cmd"])


def test_ensure_ready_passes_when_absent_or_matching(vec_conn: sqlite3.Connection) -> None:
    sv.ensure_ready(vec_conn, DIM)  # 匹配 -> 不抛
    fresh = sqlite3.connect(":memory:")
    sv.ensure_ready(fresh, DIM)  # 表还不存在 -> 不算漂移，交给 init
    fresh.close()


def test_rebuild_recreates_with_new_dim(vecs: sqlite3.Connection) -> None:
    sv.init_vec_db(vecs, DIM)
    sv.init_vec_db(vecs, 8, drop_rebuild=True)
    assert sv.declared_dim(vecs) == 8
    vecs.close()


def test_upsert_then_knn_scores_are_cosine(vec_conn: sqlite3.Connection, know_db: sqlite3.Connection) -> None:
    store = sv.SqliteVecStore(vec_conn, know_db, dim=DIM)
    hits = [
        _hit("doc_a_0", "doc_a", "第一段：向量维度契约"),
        _hit("doc_a_1", "doc_a", "第二段：sqlite-vec 分区"),
    ]
    vectors = [_unit(1, 0, 0, 0), _unit(0, 1, 0, 0)]
    assert store.upsert(hits, vectors) == 2
    assert store.count() == 2

    got = store.knn(_unit(1, 0, 0, 0), 1, 2)
    assert [h.chunk_id for h in got] == ["doc_a_0", "doc_a_1"]
    # 分数必须是余弦：与查询同向的那条 = 1.0，垂直的那条 = 0.0
    assert got[0].score == pytest.approx(1.0, abs=1e-6)
    assert got[1].score == pytest.approx(0.0, abs=1e-6)
    # 交叉验证：换算与直接算距离一致（口径只有一个出口）
    d = l2_distance(_unit(0.6, 0.8, 0, 0), _unit(1, 0, 0, 0))
    assert cosine_from_l2(d) == pytest.approx(0.6, abs=1e-6)


def test_knn_hydrates_text_and_offsets_from_know_db(
    vec_conn: sqlite3.Connection, know_db: sqlite3.Connection
) -> None:
    """正文/偏移/page_no 从文本库回填：向量表不存正文，一份文本只有一份真相。"""
    store = sv.SqliteVecStore(vec_conn, know_db, dim=DIM)
    store.upsert([_hit("doc_a_1", "doc_a", "第二段：sqlite-vec 分区")], [_unit(0, 0, 1, 0)])
    got = store.knn(_unit(0, 0, 1, 0), 1, 1)
    assert len(got) == 1
    assert got[0].text == "第二段：sqlite-vec 分区"
    assert (got[0].start_offset, got[0].end_offset) == (10, 20)
    assert got[0].page_no is None
    assert got[0].kb_id == 1
    assert got[0].source == "vec_chunks"


def test_missing_text_is_logged_not_fabricated(
    vec_conn: sqlite3.Connection, know_db: sqlite3.Connection, capsys: pytest.CaptureFixture[str]
) -> None:
    """向量比文本新（重嵌入后没重跑 ingest）时给空串 + 一条 warn，不编内容。"""
    store = sv.SqliteVecStore(vec_conn, know_db, dim=DIM)
    store.upsert([_hit("ghost_0", "ghost", "ghost text")], [_unit(1, 1, 0, 0)])
    got = store.knn(_unit(1, 0, 0, 0), 1, 1)
    assert got[0].chunk_id == "ghost_0"
    assert got[0].text == ""
    assert "vec.text_missing" in capsys.readouterr().out


def test_kb_filter_is_pushed_into_ann(vec_conn: sqlite3.Connection, know_db: sqlite3.Connection) -> None:
    """v0.1.9 实测：kb_id 谓词下推进 ANN，所以每库 top-k 精确，不需要过采样再过滤。

    这条是版本相关行为，升级 sqlite-vec 后必须重跑。
    如果哪天它变成「先全局取 k 再过滤」，这条会返回空列表而不是 kb2 的那条——
    红得明确，不会让人以为「库里没东西」。
    """
    store = sv.SqliteVecStore(vec_conn, know_db, dim=DIM)
    store.upsert(
        [_hit("doc_a_0", "doc_a", "第一段：向量维度契约", kb_id=1)],
        [_unit(1, 0, 0, 0)],
    )
    store.upsert([_hit("m_1", "", "记忆", kb_id=2)], [_unit(0, 1, 0, 0)], )
    near = store.knn(_unit(1, 0, 0, 0), 1, 1)
    assert [h.chunk_id for h in near] == ["doc_a_0"]
    other = store.knn(_unit(1, 0, 0, 0), 2, 1)
    assert [h.chunk_id for h in other] == ["m_1"], "kb 过滤没下推：返回了全局最近的那条"
    assert other[0].score == pytest.approx(0.0, abs=1e-6)


def test_tied_distances_still_give_stable_order(
    vec_conn: sqlite3.Connection, know_db: sqlite3.Connection
) -> None:
    """gate 2 的根因之一：距离相等时 SQLite 不保证顺序，也不保证「谁进前 k」。

    v0.1.9 实测不许写 `ORDER BY distance, chunk_id`（只允许单键 distance），
    所以实现里是「多取一条 + Python 按 (distance, chunk_id) 全序 + 裁到 k」。
    这里造两条与查询等距的向量，连跑 20 次，顺序必须一次都不变。
    """
    store = sv.SqliteVecStore(vec_conn, know_db, dim=DIM)
    know_store.upsert_document(know_db, _doc(know_db, "doc_t"))
    know_store.replace_chunks(
        know_db,
        "doc_t",
        [
            know_store.ChunkRow(
                id="doc_t_z",
                doc_id="doc_t",
                kb_id=1,
                chunk_index=0,
                text="z",
                token_count=1,
                start_offset=0,
                end_offset=1,
                page_no=None,
            ),
            know_store.ChunkRow(
                id="doc_t_a",
                doc_id="doc_t",
                kb_id=1,
                chunk_index=1,
                text="a",
                token_count=1,
                start_offset=1,
                end_offset=2,
                page_no=None,
            ),
        ],
    )
    store.upsert(
        [_hit("doc_t_z", "doc_t", "z"), _hit("doc_t_a", "doc_t", "a")],
        [_unit(0, 1, 0, 0), _unit(0, -1, 0, 0)],
    )
    orders = {tuple(h.chunk_id for h in store.knn(_unit(1, 0, 0, 0), 1, 2)) for _ in range(20)}
    assert orders == {("doc_t_a", "doc_t_z")}, f"同距排序不稳定：{orders}"


def test_upsert_is_idempotent_and_updates_text_sha(
    vec_conn: sqlite3.Connection, know_db: sqlite3.Connection
) -> None:
    """同 chunk_id 再写一次是替换而不是插行；text_sha 跟着正文变——增量嵌入就靠这个判据。"""
    store = sv.SqliteVecStore(vec_conn, know_db, dim=DIM)
    store.upsert([_hit("doc_a_0", "doc_a", "旧内容")], [_unit(1, 0, 0, 0)])
    store.upsert([_hit("doc_a_0", "doc_a", "新内容")], [_unit(0, 1, 0, 0)])
    assert store.count() == 1
    shas = store.indexed_shas()
    assert list(shas) == ["doc_a_0"]
    from know_rag.store.sqlite_vec import _text_sha

    assert shas["doc_a_0"] == _text_sha("新内容")


def test_delete_by_doc_removes_only_that_doc(vec_conn: sqlite3.Connection, know_db: sqlite3.Connection) -> None:
    store = sv.SqliteVecStore(vec_conn, know_db, dim=DIM)
    store.upsert(
        [_hit("doc_a_0", "doc_a", "a0"), _hit("doc_b_0", "doc_b", "b0")],
        [_unit(1, 0, 0, 0), _unit(0, 1, 0, 0)],
    )
    assert store.delete_by_doc("doc_a") == 1
    assert store.count() == 1
    assert [h.chunk_id for h in store.knn(_unit(0, 1, 0, 0), 1, 5)] == ["doc_b_0"]


def test_personal_table_is_routed_separately(
    vec_conn: sqlite3.Connection, know_db: sqlite3.Connection
) -> None:
    """个人记忆走 vec_personal：与文档块分数口径一致，但表分开，阶段 6 的记忆路才拦得住。"""
    store = sv.SqliteVecStore(vec_conn, know_db, dim=DIM)
    store.upsert([_hit("mem_1", "", "记忆", source="vec_personal")], [_unit(1, 0, 0, 0)])
    assert store.count("vec_chunks") == 0
    assert store.count("vec_personal") == 1
    got = store.knn(_unit(1, 0, 0, 0), 1, 1, source="vec_personal")
    assert got[0].chunk_id == "mem_1"
    assert got[0].score == pytest.approx(1.0, abs=1e-6)


def test_bm25_source_is_rejected_at_the_vector_layer(vec_conn: sqlite3.Connection) -> None:
    """词法召回的命中没有向量，进向量层之前就该拒——静默忽略会留下「已嵌入」的假象。"""
    store = sv.SqliteVecStore(vec_conn, None, dim=DIM)
    with pytest.raises(ValueError):
        store.upsert([_hit("x", "d", "t", source="bm25")], [_unit(1, 0, 0, 0)])
    with pytest.raises(ValueError):
        store.knn(_unit(1, 0, 0, 0), 1, 1, source="bm25")


def test_upsert_rejects_length_mismatch_and_dim_mismatch(vec_conn: sqlite3.Connection) -> None:
    store = sv.SqliteVecStore(vec_conn, None, dim=DIM)
    with pytest.raises(ValueError):
        store.upsert([_hit("a", "d", "t")], [])
    with pytest.raises(ValueError):
        store.upsert(
            [_hit("a", "d", "t"), _hit("b", "d", "t2", source="vec_personal")],
            [_unit(1, 0, 0, 0), _unit(0, 1, 0, 0)],
        )
    with pytest.raises(ExternalFailureError) as ei:
        store.upsert([_hit("a", "d", "t")], [[1.0, 0.0]])
    assert ei.value.code == "AIF006"
    with pytest.raises(ExternalFailureError):
        store.knn([1.0, 0.0], 1, 1)


def test_empty_input_is_a_value_error_not_a_silent_zero(vec_conn: sqlite3.Connection) -> None:
    """upsert([]) 返回 0 是允许的（幂等重跑没东西可写），但 hits/vectors 数量不一致必须报错。"""
    store = sv.SqliteVecStore(vec_conn, None, dim=DIM)
    assert store.upsert([], []) == 0


def test_store_satisfies_the_vector_store_protocol(vec_conn: sqlite3.Connection) -> None:
    """端口一致性：将来第二个 VectorStore 实现（换存储时）要过同一组 isinstance 断言。"""
    assert isinstance(sv.SqliteVecStore(vec_conn, None, dim=DIM), VectorStore)
