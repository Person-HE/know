"""摄取流水线：扫目录 → 读文本 → 切块 → 落库，把过程如实记成 IngestSummary。

分工（这一层只做编排，其余各管一段）：
- `plan.py`   语料计划与 label 唯一性校验
- `scan.py`   哪些文件算候选（目录黑名单、扩展名、图片引用判据）
- `readers.py` 一个文件怎么变成文本（编码回退、换行归一、OCR 拒绝）
- `chunker.py` 文本怎么变成带偏移的块
- `store.py`  怎么落库才幂等（UPSERT + 删旧插新 + prune）
- `report.py` / `gates.py` 数字怎么讲给人听、gate 怎么判

报表才是这个阶段的交付物，所以 `ingest()` 返回的是「过程记录」而不是布尔值：
每个决定（跳过、失败、备注、块数）都留在 `DocOutcome` 里，report 层直接消费它。
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from know_rag.config import get_settings
from know_rag.errors import KnowError
from know_rag.context.tokens import estimate_tokens
from know_rag.ingest.chunker import sliding_window_chunk
from know_rag.ingest.plan import CorpusRoot
from know_rag.ingest.readers import read_document
from know_rag.ingest.scan import (
    IMAGE_EXTS,
    iter_candidates,
    iter_image_candidates,
    norm_path,
    referenced_image_paths,
)
from know_rag.ingest.store import (
    ChunkRow,
    DocumentRow,
    counts,
    delete_absent,
    mark_failed,
    replace_chunks,
    upsert_document,
)


@dataclass
class DocOutcome:
    rel_path: str
    tier: str
    chars: int
    chunks: int
    notes: list[str] = field(default_factory=list)
    status: str = "indexed"
    error_code: str | None = None
    error_message: str | None = None
    # 文件原始字节的 sha256。gate2 靠它把「语料被人改了」和「同一内容两次切出不同块数」分开。
    sha: str = ""


@dataclass
class IngestSummary:
    kb_id: int
    started_at: str
    finished_at: str = ""
    roots: list[str] = field(default_factory=list)
    min_bytes: int = 0
    scanned: int = 0
    skipped_small: int = 0
    images_seen: int = 0
    images_referenced: int = 0
    chunk_params: dict[str, int | float] = field(default_factory=dict)
    outcomes: list[DocOutcome] = field(default_factory=list)
    pruned: int = 0
    db_counts: dict[str, int] = field(default_factory=dict)

    @property
    def ok(self) -> list[DocOutcome]:
        return [o for o in self.outcomes if o.status == "indexed"]

    @property
    def failed(self) -> list[DocOutcome]:
        return [o for o in self.outcomes if o.status == "failed"]


def doc_id_for(kb_id: int, rel_path: str) -> str:
    """id 只由 (kb_id, rel_path) 决定，内容变了 id 不变。

    理由见 store.py：聊天历史/引用里存的是 docId，如果按内容哈希做主键，
    重新编辑一篇笔记就会让所有历史引用指向一个不存在的 id。
    """
    digest = hashlib.sha256(f"{kb_id}\x1f{rel_path}".encode()).hexdigest()
    return f"doc_{digest[:20]}"


def ingest(
    conn: Any,
    kb_id: int,
    roots: list[CorpusRoot],
    *,
    min_bytes: int = 2000,
    max_chunk_chars: int | None = None,
    overlap_chars: int | None = None,
    prune: bool = False,
) -> IngestSummary:
    """把 roots 里的文档切块落库。

    `min_bytes` 用文件大小而不是解码后的字符数：判定发生在读取之前，
    碎片文件（几十行的日志、占位 txt）在这一层就被挡掉，报表里单独计一行，
    不与「解析失败」混在一起——前者是选择不收，后者是出了问题。
    唯一的例外是被文档引用的图片：它承载的是文里已经指过去的信息，
    大小不是「值不值得收」的判据。
    """
    summary = IngestSummary(
        kb_id=kb_id,
        started_at=datetime.now(UTC).isoformat(timespec="seconds"),
        roots=[f"{r.tier}:{r.label}" for r in roots],
        min_bytes=min_bytes,
    )
    conf = get_settings()
    summary.chunk_params = {
        "max_chars": conf.chunk_max_chars if max_chunk_chars is None else max_chunk_chars,
        "overlap_chars": conf.chunk_overlap_chars if overlap_chars is None else overlap_chars,
        "overlap_max_ratio": conf.chunk_overlap_max_ratio,
    }
    image_files = iter_image_candidates(roots)
    summary.images_seen = len(image_files)
    refs = referenced_image_paths(roots)
    image_items = [item for item in image_files if norm_path(item[1]) in refs]
    summary.images_referenced = len(image_items)
    candidates = sorted(iter_candidates(roots) + image_items, key=lambda item: item[2])
    keep_rel_paths: set[str] = set()

    for root, path, rel in candidates:
        summary.scanned += 1
        keep_rel_paths.add(rel)
        raw = path.read_bytes()
        is_image = path.suffix.lower() in IMAGE_EXTS
        if len(raw) < min_bytes and not is_image:
            summary.skipped_small += 1
            continue

        did = doc_id_for(kb_id, rel)
        sha = hashlib.sha256(raw).hexdigest()
        stat = path.stat()
        base = DocumentRow(
            id=did,
            kb_id=kb_id,
            tier=root.tier,
            rel_path=rel,
            abs_path=str(path),
            ext=path.suffix.lower(),
            doc_type="unknown",
            size_bytes=stat.st_size,
            mtime_ms=stat.st_mtime,
            sha256=sha,
            page_count=None,
            notes="[]",
            status="indexed",
            parse_error=None,
        )

        try:
            result = read_document(path)
        except KnowError as exc:
            # 失败也落库，且带 code：报表那一行「为什么少一篇」要能事后查。
            # 这里不写 `except Exception: continue`——同一故障在摄取链路上必须抛出来，
            # 只有本项目已分类的业务错误（KnowError）才允许记为 failed 继续。
            mark_failed(
                conn,
                DocumentRow(
                    **{
                        **base.__dict__,
                        "status": "failed",
                        "parse_error": f"{exc.code}: {exc.message}",
                    }
                ),
            )
            summary.outcomes.append(
                DocOutcome(
                    rel_path=rel,
                    tier=root.tier,
                    chars=0,
                    chunks=0,
                    status="failed",
                    error_code=exc.code,
                    error_message=exc.message,
                )
            )
            continue

        boundaries = sliding_window_chunk(result.text, max_chunk_chars, overlap_chars)
        chunk_rows = [
            ChunkRow(
                id=f"{did}_{i}",
                doc_id=did,
                kb_id=kb_id,
                chunk_index=i,
                text=b.text,
                token_count=estimate_tokens(b.text),
                start_offset=b.start_offset,
                end_offset=b.end_offset,
                page_no=None,
            )
            for i, b in enumerate(boundaries)
        ]
        upsert_document(
            conn,
            DocumentRow(
                **{
                    **base.__dict__,
                    "doc_type": result.doc_type,
                    "page_count": result.page_count,
                    "notes": json.dumps(result.notes, ensure_ascii=False),
                }
            ),
        )
        replace_chunks(conn, did, chunk_rows)
        summary.outcomes.append(
            DocOutcome(
                rel_path=rel,
                tier=root.tier,
                chars=len(result.text),
                chunks=len(chunk_rows),
                notes=list(result.notes),
                sha=sha,
            )
        )

    if prune:
        summary.pruned = delete_absent(conn, kb_id, keep_rel_paths)
    conn.commit()
    summary.db_counts = counts(conn, kb_id)
    summary.finished_at = datetime.now(UTC).isoformat(timespec="seconds")
    return summary


__all__ = ["DocOutcome", "IngestSummary", "doc_id_for", "ingest"]
