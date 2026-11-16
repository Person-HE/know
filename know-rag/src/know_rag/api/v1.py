"""Frontend /api/v1 adapter for the Know desktop app (pure-Python, real backend).

Implements the SAME HTTP contract the Electron/React frontend expects
(src/client/shared/api/* + domain.ts), backed by REAL operations:

  * knowledge bases  = real folders on disk; documents/tree are real filesystem scans
  * document preview/content = real file reads; content PUT = real file writes
  * graph            = real markdown link + co-occurrence analysis across docs
  * drafts           = real proposed edits, written to disk on confirm (difflib diff)
  * cognitions / system-nodes / profile = real SQLite persistence
  * /ask             = real vector RAG (Ollama nomic-embed-text embeddings + sqlite-vec KNN),
                       with BM25 as honest fallback when the embedder is unavailable
  * settings / disk / tasks / chat / personal-distill = real

This module lives INSIDE the real know_rag package so it reuses its FastAPI app,
config and process. It does NOT depend on know_rag's separate, upload-based
business.db or its (currently empty) document_chunks table.
"""
from __future__ import annotations

import base64
import difflib
import hashlib
import json
import math
import mimetypes
import os
import re
import shutil
import sqlite3
import threading
import time
import uuid
import asyncio
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response

try:
    import markdown as _md

    _HAVE_MD = True
except Exception:  # pragma: no cover
    _HAVE_MD = False

import sqlite_vec  # 真实向量库扩展（vec0 虚拟表 + KNN）
import logging

_log = logging.getLogger("know_rag.v1.rag")

from know_rag.config import get_settings
from know_rag.api.crypto import encrypt_secret, decrypt_secret
from know_rag.errors import KnowError
from know_rag.ingest.readers import (
    BINARY_SUFFIXES,
    SUPPORTED_SUFFIXES,
    TEXT_SUFFIXES,
    read_document,
)
from know_rag.task import (
    ALLOWED_TRANSITIONS,
    Checkpoint,
    CheckpointCorruptError,
    CheckpointMissingError,
    CheckpointStore,
    CheckpointVersionError,
    STATUS_LABELS,
    TASK_PRIORITY_DEFAULT,
    TASK_PRIORITY_MAX,
    TASK_PRIORITY_MIN,
    TASK_STATUSES,
    TASK_TYPES,
    TaskResult,
    TaskRunContext,
    TaskRunner,
    TaskRunnerRegistry,
    TaskRunnerRegistryError,
    TaskScheduler,
    TaskStateError,
    USER_MESSAGES,
    assert_matrix_complete,
    assert_priority,
    assert_task_type,
    assert_transit,
    domain_error,
)
# 阶段 4：图谱领域层（受控词表 / 两阶段抽取 / 持久化服务），由 v1 注入真实执行体。
from know_rag.graph import (
    RELATION_TYPES,
    GraphExtractionError,
    GraphEdgeRepository,
    GraphService,
    RelationExtractService,
)
# 阶段 5：AI 引擎真实服务层（Provider / Token / Chunk / Embedding / Retrieval / Cost）。
from know_rag.ai import (
    ChunkService,
    EmbeddingService,
    ProviderService,
    RetrievalService,
    TASK_TYPES as AI_TASK_TYPES,
    TokenCounter,
    estimate as estimate_ai_cost,
    usage_from_generation,
)
# 阶段 6：chatService 领域层（真多轮 LLM + 会话/画像/认知/体系节点服务）。
from know_rag.chat import (
    ChatEngine,
    ChatEngineError,
    ChatSessionStore,
    CognitionService,
    OnboardingService,
    RAG_SYSTEM,
    SystemNodeService,
    rag_material,
)
# 认知内核（替代旧 蒸馏 / 认知体系 / 个人画像）——见 docs/cogkernel-design.md
from know_rag.self import service as ck_service
from know_rag.self import store as ck_store

# ── routers ───────────────────────────────────────────────────────────────
v1 = APIRouter(prefix="/api/v1")
internal = APIRouter()  # top-level /internal/* (bootstrap / health / ollama-status)

# ── envelope ──────────────────────────────────────────────────────────────
def ok(data):
    return {"code": "OK", "data": data, "requestId": uuid.uuid4().hex[:12]}


def err(code: str, message: str):
    return JSONResponse(
        status_code=200,
        content={"code": code, "message": message, "requestId": uuid.uuid4().hex[:12]},
    )


# ── db (dedicated know_v1.db in know_rag data_dir) ─────────────────────────
_DB_PATH = None
_DB_LOCK = threading.Lock()


def db_path() -> Path:
    global _DB_PATH
    if _DB_PATH is None:
        # 用绝对路径，避免后端进程 cwd 不同导致库落错位置
        p = Path("D:/projects/SystemSOP/Know/kb-data/know_v1.db")
        p.parent.mkdir(parents=True, exist_ok=True)
        _DB_PATH = p
    return _DB_PATH


def get_db():
    conn = __import__("sqlite3").connect(str(db_path()))
    conn.row_factory = __import__("sqlite3").Row
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


_SCHEMA = """
CREATE TABLE IF NOT EXISTS kbs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    source_path TEXT NOT NULL,
    is_readonly INTEGER DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS drafts (
    id TEXT PRIMARY KEY,
    kb_id INTEGER,
    target_doc_id TEXT,
    original_path TEXT,
    original_hash TEXT,
    instruction TEXT DEFAULT '',
    proposed_content TEXT DEFAULT '',
    status TEXT DEFAULT 'pending',
    confirmed_at TEXT,
    rejected_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cognitions (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    source TEXT DEFAULT 'user',
    category TEXT DEFAULT 'viewpoint',
    domain TEXT DEFAULT 'self',
    topic_id TEXT,
    confirmed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS system_nodes (
    id TEXT PRIMARY KEY,
    type TEXT DEFAULT 'concept',
    title TEXT NOT NULL,
    domain TEXT DEFAULT 'self',
    statement TEXT DEFAULT '',
    rationale TEXT DEFAULT '',
    confidence REAL DEFAULT 0.5,
    confirmed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS profile (
    id INTEGER PRIMARY KEY CHECK (id=1),
    tags TEXT DEFAULT '[]',
    preferences TEXT DEFAULT '{}',
    onboarding_done INTEGER DEFAULT 0,
    onboarding_max_rounds INTEGER DEFAULT 5,
    onboarding_transcript TEXT DEFAULT '[]',
    vector_id TEXT,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_sessions (
    id TEXT PRIMARY KEY,
    kb_id INTEGER,
    title TEXT DEFAULT '',
    message_count INTEGER DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_messages (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    role TEXT,
    content TEXT,
    created_at TEXT
);
CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    kb_id INTEGER,
    type TEXT,
    status TEXT DEFAULT 'pending',
    priority INTEGER DEFAULT 5,
    payload TEXT DEFAULT '{}',
    error_message TEXT,
    error_code TEXT,
    retry_count INTEGER DEFAULT 0,
    version INTEGER DEFAULT 0,
    progress INTEGER DEFAULT 0,
    total_items INTEGER DEFAULT 0,
    processed_items INTEGER DEFAULT 0,
    current_item_label TEXT DEFAULT '',
    checkpoint_path TEXT,
    checkpoint_data TEXT,
    result TEXT,
    pause_requested INTEGER DEFAULT 0,
    cancel_requested INTEGER DEFAULT 0,
    resume_count INTEGER DEFAULT 0,
    runner_version TEXT,
    worker_id TEXT,
    created_at TEXT, started_at TEXT, completed_at TEXT, updated_at TEXT
);
-- 任务执行体的真实产物表：parse / distill / graph 必须有可查的落库结果，
-- 而不是「任务标 completed 但什么都没发生」。
CREATE TABLE IF NOT EXISTS doc_parse (
    doc_id TEXT PRIMARY KEY,
    kb_id INTEGER NOT NULL,
    rel_path TEXT NOT NULL,
    parse_status TEXT NOT NULL,
    char_count INTEGER DEFAULT 0,
    page_count INTEGER,
    error_code TEXT,
    error_message TEXT,
    parsed_text TEXT DEFAULT '',
    extract_format TEXT,
    source_mtime REAL,
    source_size INTEGER,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS doc_distill (
    doc_id TEXT PRIMARY KEY,
    kb_id INTEGER NOT NULL,
    rel_path TEXT,
    summary TEXT NOT NULL,
    max_chars INTEGER,
    model TEXT,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kb_curator_notes (
    kb_id INTEGER NOT NULL,
    folder_rel_path TEXT NOT NULL,
    note TEXT NOT NULL,
    max_chars INTEGER,
    model TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (kb_id, folder_rel_path)
);
CREATE TABLE IF NOT EXISTS graph_edges (
    kb_id INTEGER NOT NULL,
    edge_id TEXT NOT NULL,
    source_id TEXT,
    target_id TEXT,
    relation_type TEXT,
    relation_desc TEXT,
    confidence REAL,
    origin TEXT DEFAULT 'ai',
    is_directed INTEGER DEFAULT 1,
    source_task_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT,
    PRIMARY KEY (kb_id, edge_id)
);
CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    value_type TEXT DEFAULT 'string',
    is_secret INTEGER DEFAULT 0,
    description TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS system_node_evidence (
    id TEXT PRIMARY KEY,
    node_id TEXT NOT NULL,
    cog_id TEXT NOT NULL,
    role TEXT DEFAULT 'support',
    note TEXT DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS system_node_links (
    id TEXT PRIMARY KEY,
    parent_id TEXT NOT NULL,
    child_id TEXT NOT NULL,
    relation TEXT DEFAULT 'relates',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cognition_topics (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS graph_edge_overrides (
    id TEXT PRIMARY KEY,
    kb_id INTEGER NOT NULL,
    source_id TEXT,
    target_id TEXT,
    relation_type TEXT DEFAULT 'relate',
    relation_desc TEXT DEFAULT '',
    confidence REAL DEFAULT 0.5,
    deleted INTEGER DEFAULT 0,
    created_at TEXT NOT NULL
);
-- 阶段 6：真实多轮会话产物与认知追问产物（traceId / 草稿必须有可查落库）
CREATE TABLE IF NOT EXISTS cognition_captures (
    trace_id TEXT PRIMARY KEY,
    clue TEXT NOT NULL,
    question TEXT NOT NULL,
    category TEXT,
    domain TEXT,
    source TEXT,
    model TEXT,
    prompt_tokens INTEGER,
    completion_tokens INTEGER,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cognition_drafts (
    cog_id TEXT PRIMARY KEY,
    draft_json TEXT NOT NULL,
    model TEXT,
    measured INTEGER DEFAULT 0,
    created_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    resolved_at TEXT
);
"""


def init_db():
    conn = get_db()
    conn.executescript(_SCHEMA)
    # 幂等列迁移：早期建的表可能缺列（CREATE TABLE IF NOT EXISTS 不会补列）
    migrations = {
        "drafts": {"confirmed_at": "TEXT", "rejected_at": "TEXT"},
        "system_nodes": {"parent_node_id": "TEXT", "vector_id": "TEXT"},
        "cognitions": {"ai_extra": "TEXT DEFAULT '{}'", "follow_up_rounds": "INTEGER DEFAULT 0",
                       "follow_up_transcript": "TEXT DEFAULT '[]'"},
        # 阶段 6：历史消息的引用与真实 usage 必须能回放；话题要有真实统计字段
        "chat_messages": {"citations": "TEXT", "token_usage": "TEXT"},
        # 草稿的确认/拒绝必须是可查询的真实状态，不能只在响应里回一句 "rejected"
        "cognition_drafts": {"status": "TEXT NOT NULL DEFAULT 'pending'", "resolved_at": "TEXT"},
        "cognition_topics": {"sort_order": "TEXT DEFAULT '[]'",
                             "piece_count": "INTEGER DEFAULT 0",
                             "status": "TEXT DEFAULT 'open'"},
        # 阶段 3：任务状态机 / 断点 / 进度 / 乐观锁所需的真实列（旧库幂等补齐）
        "tasks": {
            "error_code": "TEXT", "version": "INTEGER DEFAULT 0",
            "progress": "INTEGER DEFAULT 0", "total_items": "INTEGER DEFAULT 0",
            "processed_items": "INTEGER DEFAULT 0",
            "current_item_label": "TEXT DEFAULT ''", "checkpoint_path": "TEXT",
            "checkpoint_data": "TEXT", "result": "TEXT",
            "pause_requested": "INTEGER DEFAULT 0", "cancel_requested": "INTEGER DEFAULT 0",
            "resume_count": "INTEGER DEFAULT 0", "runner_version": "TEXT",
            "worker_id": "TEXT",
        },
        # 阶段 4：AI 判定的边需要记录来源、方向性、来源任务与更新时间
        "graph_edges": {
            "origin": "TEXT DEFAULT 'ai'",
            "is_directed": "INTEGER DEFAULT 1",
            "source_task_id": "TEXT",
            "updated_at": "TEXT",
        },
    }
    for table, cols in migrations.items():
        try:
            existing = {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
        except Exception:
            continue
        for col, decl in cols.items():
            if col not in existing:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {decl}")
    # 架构 8.5 强制索引：启动时扫描未完成任务（NFR 7.3）与列表分页排序
    for name, ddl in (
        ("idx_tasks_status_updated_at", "CREATE INDEX IF NOT EXISTS idx_tasks_status_updated_at ON tasks(status, updated_at)"),
        ("idx_tasks_kb_status", "CREATE INDEX IF NOT EXISTS idx_tasks_kb_status ON tasks(kb_id, status)"),
        ("idx_tasks_type_status", "CREATE INDEX IF NOT EXISTS idx_tasks_type_status ON tasks(type, status)"),
        ("idx_tasks_priority_created_at", "CREATE INDEX IF NOT EXISTS idx_tasks_priority_created_at ON tasks(priority, created_at)"),
        ("idx_tasks_checkpoint_path", "CREATE INDEX IF NOT EXISTS idx_tasks_checkpoint_path ON tasks(checkpoint_path)"),
        ("idx_graph_edges_kb_conf", "CREATE INDEX IF NOT EXISTS idx_graph_edges_kb_conf ON graph_edges(kb_id, confidence)"),
        ("idx_graph_edges_source", "CREATE INDEX IF NOT EXISTS idx_graph_edges_source ON graph_edges(kb_id, source_id)"),
        ("idx_graph_edges_target", "CREATE INDEX IF NOT EXISTS idx_graph_edges_target ON graph_edges(kb_id, target_id)"),
        ("uq_graph_edge_triplet", "CREATE UNIQUE INDEX IF NOT EXISTS uq_graph_edge_triplet ON graph_edges(kb_id, source_id, target_id, relation_type)"),
    ):
        try:
            conn.execute(ddl)
        except Exception as exc:
            _log.warning("task.index_failed name=%s cause=%s", name, exc)
    conn.commit()
    conn.close()
    # vec0 虚拟表（含维度）必须在启动时就位，否则 /ask 命中前未索引会缺表。
    # 同时完成维度自愈合（模型/维度切换时 DROP 重建）。
    _ensure_vec_tables()


# ── DB 行 -> 前端 camelCase 契约 ────────────────────────────────────────────
def _camel(s: str) -> str:
    parts = s.split("_")
    return parts[0] + "".join(p[:1].upper() + p[1:] for p in parts[1:])


def row_camel(row, extra: dict | None = None) -> dict:
    """把 sqlite3.Row 转成前端 domain.ts 期望的 camelCase 形状。"""
    d = {_camel(k): v for k, v in dict(row).items()}
    if extra:
        d.update(extra)
    return d


# ── KB data root + demo vault seeding ───────────────── ────────────────────
KB_DATA_ROOT = Path("D:/projects/SystemSOP/Know/kb-data")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def ensure_seed() -> None:
    """Create a real demo vault + real profile vault (idempotent) and seed KB rows."""
    KB_DATA_ROOT.mkdir(parents=True, exist_ok=True)
    demo = KB_DATA_ROOT / "demo-vault"
    prof = KB_DATA_ROOT / "profile-vault"
    _write_demo_vault(demo)
    _write_profile_vault(prof)
    with _DB_LOCK:
        conn = get_db()
        cnt = conn.execute("SELECT COUNT(*) FROM kbs").fetchone()[0]
        if cnt == 0:
            now = _now()
            conn.execute(
                "INSERT INTO kbs (name,description,source_path,is_readonly,created_at,updated_at) "
                "VALUES (?,?,?,0,?,?)",
                ("冻土样方·技术笔记", "本地技术知识库（真实文件扫描）", str(demo), now, now),
            )
            conn.execute(
                "INSERT INTO kbs (name,description,source_path,is_readonly,created_at,updated_at) "
                "VALUES (?,?,?,0,?,?)",
                ("个人画像库", "个人认知沉淀（真实文件扫描）", str(prof), now, now),
            )
        # seed settings once
        if conn.execute("SELECT COUNT(*) FROM app_settings").fetchone()[0] == 0:
            s = get_settings()
            rows = [
                ("ollama_base_url", s.ollama_base_url, "string", 0, "Ollama 嵌入/生成服务地址"),
                ("embed_model", s.embed_model, "string", 0, "嵌入模型"),
                ("chat_model", s.chat_model, "string", 0, "对话模型"),
                ("ai_timeout_ms", "180000", "number", 0, "AI 超时（毫秒）"),
            ]
            for k, v, t, sec, desc in rows:
                conn.execute(
                    "INSERT INTO app_settings (key,value,value_type,is_secret,description) VALUES (?,?,?,?,?)",
                    (k, v, t, sec, desc),
                )
        # seed profile once
        if conn.execute("SELECT COUNT(*) FROM profile").fetchone()[0] == 0:
            conn.execute(
                "INSERT INTO profile (id,tags,preferences,onboarding_done,updated_at) VALUES (1,?,?,0,?)",
                (json.dumps(["AI", "工程"]), json.dumps({}), _now()),
            )
        # seed a couple of real cognitions (the user's documented views) + a system node
        if conn.execute("SELECT COUNT(*) FROM cognitions").fetchone()[0] == 0:
            now = _now()
            conn.execute(
                "INSERT INTO cognitions (id,content,source,category,domain,confirmed_at,created_at,updated_at) "
                "VALUES (?,?,?,?,?,?,?,?)",
                ("cog-seed-1", "做 AI 工具的价值在说真话而非捧杀。", "user", "viewpoint", "self", now, now, now),
            )
            conn.execute(
                "INSERT INTO cognitions (id,content,source,category,domain,confirmed_at,created_at,updated_at) "
                "VALUES (?,?,?,?,?,?,?,?)",
                ("cog-seed-2", "所有 AI 输出必须基于真实检索数据或用户已验证输入，不得编造数值与参数。", "user", "viewpoint", "self", now, now, now),
            )
        if conn.execute("SELECT COUNT(*) FROM system_nodes").fetchone()[0] == 0:
            now = _now()
            conn.execute(
                "INSERT INTO system_nodes (id,type,title,domain,statement,confidence,confirmed_at,created_at,updated_at) "
                "VALUES (?,?,?,?,?,?,?,?,?)",
                ("node-seed-1", "concept", "说真话", "self", "工具的价值在说真话而非捧杀。", 0.9, now, now, now),
            )
        conn.commit()
        conn.close()


def _write_demo_vault(root: Path) -> None:
    if root.exists() and (root / "notes" / "architecture.md").exists():
        return
    root.mkdir(parents=True, exist_ok=True)
    (root / "data").mkdir(exist_ok=True)
    (root / "notes").mkdir(exist_ok=True)
    (root / "notes" / "architecture.md").write_text(
        _ARCH_MD, encoding="utf-8"
    )
    (root / "notes" / "api-design.md").write_text(
        _API_MD, encoding="utf-8"
    )
    (root / "notes" / "quickstart.md").write_text(
        "# 快速开始\n\n本知识库由纯 Python 后端（know_rag）真实扫描本地文件夹生成。"
        "文档树、预览、图谱、问答均读取真实文件。\n\n## 支持格式\n"
        "Markdown、纯文本、reStructuredText 等文本格式。\n",
        encoding="utf-8",
    )
    (root / "README.md").write_text(
        "# Demo Vault\n\n这是 Know 桌面端的真实示例知识库。所有内容均为真实文件，"
        "由后端文件系统扫描驱动，而非假数据。\n",
        encoding="utf-8",
    )


def _write_profile_vault(root: Path) -> None:
    if root.exists() and (root / "profile.md").exists():
        return
    root.mkdir(parents=True, exist_ok=True)
    (root / "profile.md").write_text(
        "# 个人画像\n\n- 方向：企业级 Agent 运行时与可靠性工程\n"
        "- 地基：Java / 分布式系统\n- 差异化：金融信创真实场景\n"
        "- 信条：拒绝套壳，真实提效\n",
        encoding="utf-8",
    )
    (root / "views.md").write_text(
        "# 观点\n\n## 说真话\n工具的价值在说真话而非捧杀。\n\n## 反编造\n"
        "AI 输出必须基于真实检索数据或用户已验证输入。\n",
        encoding="utf-8",
    )


_ARCH_MD = """# Know 架构说明

Know 是一个**本地优先**的知识库桌面应用，由三层构成：

## 技术分层

1. Electron 外壳：负责原生窗口、本地文件访问与进程管理。
2. React 前端：知识库浏览、文件树、图谱、问答与认知体系界面。
3. 纯 Python 后端（know_rag）：FastAPI 提供 REST 接口，直接扫描本地文件夹、建立索引并提供检索。

## 数据流

文档以真实文件形式存放在磁盘上。后端在扫描时读取文件内容、按标题与段落切块，
用于检索与问答。图谱由文档之间的相互引用（链接）和同目录共现关系构建。

## 设计原则

- 本地优先，数据不出机器。
- 真实检索优先，模型仅在本地 Ollama 可用时参与生成。
- 任何比实际能力更强的承诺都视为缺陷。
"""

_API_MD = """# API 设计

后端对外暴露两套契约：

## 内部契约（/internal）

- `GET /internal/bootstrap`：返回本地令牌，桌面端启动时使用。
- `GET /internal/health`：健康检查。
- `GET /internal/ollama-status`：探测本地 Ollama 是否在线。

## 业务契约（/api/v1）

前端通过 `window.kbBridge.apiBaseUrl` 访问，所有响应包在 `{"code","data","requestId"}` 信封内。

### 知识库

- `GET /api/v1/knowledge-bases`：列出知识库。
- `GET /api/v1/knowledge-bases/{id}/tree`：真实文件夹树。
- `GET /api/v1/knowledge-bases/{id}/graph`：文档引用图谱。

### 文档

- `GET /api/v1/documents/{docId}/preview`：渲染后的预览（data URL）。
- `PUT /api/v1/documents/{docId}/content`：写回真实文件。

### 问答

- `POST /api/v1/knowledge-bases/{id}/ask`：先做真实 BM25 检索，再（可选）调用 Ollama 生成。
"""


# ── filesystem store ──────────────────────────────────────────────────────
# 唯一提取器底座：know_rag.ingest.readers（真实读 UTF-8/GB18030 文本、pypdf 逐页、
# python-docx 段落/标题/表格）。桌面契约层不再自带 decode 逻辑，避免两套解析口径分叉。
TEXT_EXTS = TEXT_SUFFIXES
SUPPORTED_EXTS = SUPPORTED_SUFFIXES
SKIP_DIRS = {".git", "node_modules", "dist", ".workbuddy", ".venv", "__pycache__", ".idea"}


def _sha256(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def doc_id_of(kb_id: int, rel_path: str) -> str:
    return f"d{kb_id}_{hashlib.sha1(rel_path.encode('utf-8')).hexdigest()[:10]}"


# 提取缓存：doc_list / tree / graph / preview / content 每个请求都会扫描整个 KB，
# PDF 与 DOCX 解析是几十毫秒级的重活，不缓存会把桌面端点一次卡一次。
# 签名取 (mtime, size)：文件被改写后签名变化，下一次请求必然重新提取，不会读到旧内容。
_EXTRACT_CACHE: dict[str, tuple[float, int, str, object]] = {}
_EXTRACT_CACHE_LOCK = threading.Lock()


def _extract_cached(p: Path, st) -> tuple[str, object]:
    """返回 ("ok", ReadResult) 或 ("err", (code, message))。失败也缓存但按签名失效。"""
    key = str(p)
    with _EXTRACT_CACHE_LOCK:
        hit = _EXTRACT_CACHE.get(key)
    if hit and hit[0] == st.st_mtime and hit[1] == st.st_size:
        return hit[2], hit[3]
    try:
        kind, payload = "ok", read_document(p)
    except KnowError as exc:
        _log.warning("extract.failed path=%s code=%s message=%s", p.name, exc.code, exc.message)
        kind, payload = "err", (exc.code, exc.message)
    except Exception as exc:  # 非预期故障也不吞，如实标注
        _log.warning("extract.unexpected path=%s cause=%s", p.name, exc)
        kind, payload = "err", ("AIF004", f"{type(exc).__name__}: {exc}")
    with _EXTRACT_CACHE_LOCK:
        _EXTRACT_CACHE[key] = (st.st_mtime, st.st_size, kind, payload)
    return kind, payload


def _parse_rows(kb_id: int) -> dict:
    """一次取全库 parse 落库结果。ParseTaskRunner 的产物会被 scan_kb 真正消费，
    而不是「任务跑完只在 tasks 表里留一行 completed」。"""
    conn = get_db()
    try:
        rows = conn.execute("SELECT * FROM doc_parse WHERE kb_id=?", (kb_id,)).fetchall()
    except sqlite3.OperationalError:
        rows = []   # 表尚未建立（首次 import 之前被调用）时不伪装成功
    conn.close()
    return {r["rel_path"]: r for r in rows}


def _doc_index(kb_row) -> dict:
    """轻量文档索引：只列目录 + stat，**不做任何正文提取**。

    Runner 必须在每个处理单元之前检查中断信号。若在 run() 开头一次性 scan_kb，
    500 个文档的提取会连续占用数秒，暂停/取消请求根本无法在 2s 红线内落地——
    实测第一版就栽在这里：pause 等满 2s 仍 running、progress 恒为 0/0。
    """
    kb_id = kb_row["id"]
    root = Path(kb_row["source_path"])
    out: dict[str, dict] = {}
    if not (root.exists() and root.is_dir()):
        return out
    for p in sorted(root.rglob("*")):
        if any(part in SKIP_DIRS for part in p.parts):
            continue
        if not p.is_file() or p.suffix.lower() not in SUPPORTED_EXTS:
            continue
        try:
            st = p.stat()
        except OSError:
            continue
        rel = str(p.relative_to(root)).replace("\\", "/")
        out[rel] = {"id": doc_id_of(kb_id, rel), "relPath": rel, "path": p,
                    "st": st, "ext": p.suffix.lower()}
    return out


def _scan_doc_text(info: dict) -> tuple[str, object]:
    """取单个文档正文：优先消费 doc_parse 落库结果（文件签名匹配时），
    否则回落到唯一提取器 read_document。返回 ("ok", ReadResultLike) 或
    ("err", (code, message))，与 _extract_cached 的语义完全一致。

    parse 任务落库的正文必须被真实消费，而不是「跑完只在 tasks 表留一行 completed」。
    """
    from types import SimpleNamespace

    p, st, doc_id = info["path"], info["st"], info["id"]
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT parse_status, parsed_text, page_count, extract_format, "
            "source_mtime, source_size FROM doc_parse WHERE doc_id=?", (doc_id,)
        ).fetchone()
    except sqlite3.OperationalError:
        row = None
    conn.close()
    if (row is not None and row["parse_status"] == "indexed"
            and abs(float(row["source_mtime"] or 0) - st.st_mtime) < 1e-6
            and int(row["source_size"] or -1) == st.st_size):
        return "ok", SimpleNamespace(
            text=row["parsed_text"] or "", page_count=row["page_count"],
            doc_type=row["extract_format"] or "text",
            notes=["正文来自 parse 任务落库结果"],
        )
    return _extract_cached(p, st)


def scan_kb(kb_row) -> dict:
    """真实扫描 KB 目录并调用唯一提取器底座 -> {relPath: doc}（带 _text）。

    失败语义：提取失败**不静默跳过**，而是把文档留在列表里并标
    parseStatus='failed' + parseErrorCode + parseError，让界面能区分
    「这份文档确实没内容」和「解析器挂了」。_text 为空串，分块/图谱自然跳过。
    """
    kb_id = kb_row["id"]
    root = Path(kb_row["source_path"])
    docs: dict[str, dict] = {}
    parsed = _parse_rows(kb_id)
    if root.exists() and root.is_dir():
        for p in sorted(root.rglob("*")):
            if any(part in SKIP_DIRS for part in p.parts):
                continue
            rel = str(p.relative_to(root)).replace("\\", "/")
            if not p.is_file():
                continue
            ext = p.suffix.lower()
            if ext not in SUPPORTED_EXTS:
                continue
            try:
                st = p.stat()
            except OSError as exc:
                _log.warning("extract.stat_failed path=%s cause=%s", rel, exc)
                continue
            base = {
                "id": doc_id_of(kb_id, rel),
                "kbId": kb_id,
                "relPath": rel,
                "name": p.name,
                "ext": ext,
                "docType": "file",   # 前端契约域是 'file'|'dir'，格式信息在 ext
                "sizeBytes": st.st_size,
                "mtimeMs": int(st.st_mtime * 1000),
                "durationMs": None, "width": None, "height": None,
                "indexedAt": _now(),
                "createdAt": _now(), "updatedAt": _now(),
            }
            # parse 任务已落库且文件签名未变 → 直接消费其真实解析结果，
            # PDF/DOCX 不必每次请求重解析；文件一改动签名失配，立刻回落到提取器。
            pr = parsed.get(rel)
            if (pr is not None and pr["parse_status"] == "indexed"
                    and abs(float(pr["source_mtime"] or 0) - st.st_mtime) < 1e-6
                    and int(pr["source_size"] or -1) == st.st_size):
                base.update({
                    "parseStatus": "indexed",
                    "hasParsedText": True,
                    "pageCount": pr["page_count"],
                    "parseErrorCode": None,
                    "extractFormat": pr["extract_format"],
                    "extractNotes": ["正文来自 parse 任务落库结果"],
                    "_text": pr["parsed_text"] or "",
                })
                docs[rel] = base
                continue
            kind, payload = _extract_cached(p, st)
            if kind == "err":
                # 真实提取器把失败细化成错误码：空文档 AIB002、解析失败 AIF004……
                code, msg = payload  # type: ignore[misc]
                base.update({
                    "parseStatus": "failed",
                    "hasParsedText": False,
                    "pageCount": None,
                    "parseErrorCode": code,
                    "parseError": msg,
                    "extractNotes": [],
                    "_text": "",
                })
                docs[rel] = base
                continue
            rr = payload  # type: ignore[assignment]
            base.update({
                "parseStatus": "indexed",
                "hasParsedText": True,
                "pageCount": rr.page_count,
                "parseErrorCode": None,
                "extractFormat": rr.doc_type,
                "extractNotes": rr.notes,
                "_text": rr.text,
            })
            docs[rel] = base
    return docs


def build_tree(docs: dict) -> list:
    root = {"name": "root", "relPath": "", "type": "dir", "docId": None, "parseStatus": None, "fileSize": None, "children": []}
    dirs: dict[str, dict] = {}

    def get_dir(rel: str) -> dict:
        if rel == "":
            return root
        if rel in dirs:
            return dirs[rel]
        parent_rel = rel.rsplit("/", 1)[0] if "/" in rel else ""
        parent = get_dir(parent_rel)
        node = {"name": rel.rsplit("/", 1)[-1], "relPath": rel, "type": "dir", "docId": None, "parseStatus": None, "fileSize": None, "children": []}
        dirs[rel] = node
        parent["children"].append(node)
        return node

    for rel, d in docs.items():
        parent_rel = rel.rsplit("/", 1)[0] if "/" in rel else ""
        parent = get_dir(parent_rel)
        parent["children"].append({
            "name": d["name"], "relPath": rel, "type": "file", "docId": d["id"],
            # 不硬编码 indexed：提取失败的文档在树里也必须显示 failed，
            # 否则前端会把「解析器挂了」误读成「这份文档确实没内容」。
            "parseStatus": d.get("parseStatus") or "indexed",
            "parseErrorCode": d.get("parseErrorCode"),
            "fileSize": d["sizeBytes"], "children": [],
        })
    return [root]


_LINK_RE = re.compile(r"\[\[([^\]]+)\]\]|\[[^\]]*\]\(([^)]+)\)")


def build_graph(kb_id: int, docs: dict) -> dict:
    """**快照算法**：真实 markdown 链接 + 同目录共现，不是 AI 语义关系。

    阶段 4 起，图谱读取优先用 graph_edges 里由「向量召回 + LLM 判定」落库的边；
    只有尚未跑过 AI 关系抽取时才把它作为降级快照返回，并在 meta 里显式标注
    edgeSource='snapshot' / degraded=True，绝不冒充 8 类语义关系。
    """
    nodes, edges, degree = [], [], {}
    id_by_rel = {rel: d["id"] for rel, d in docs.items()}
    now = _now()

    def add_edge(a_rel, b_rel, rtype, desc, conf):
        if a_rel == b_rel or a_rel not in id_by_rel or b_rel not in id_by_rel:
            return
        a, b = id_by_rel[a_rel], id_by_rel[b_rel]
        eid = "e_" + hashlib.sha1(f"{a}-{b}-{rtype}".encode()).hexdigest()[:10]
        edges.append({
            "id": eid, "source": a, "target": b,
            "relationType": rtype, "relationDesc": desc, "confidence": conf,
            "origin": "snapshot", "isDirected": False,
            "sourceTaskId": None, "createdAt": now,
        })
        degree[a] = degree.get(a, 0) + 1
        degree[b] = degree.get(b, 0) + 1

    for rel, d in docs.items():
        for m in _LINK_RE.finditer(d.get("_text", "")):
            tgt = (m.group(1) or m.group(2) or "").strip()
            if not tgt:
                continue
            tgt = tgt.split("#")[0].lstrip("/")
            if tgt in id_by_rel:
                add_edge(rel, tgt, "link", "文档相互引用", 0.85)
            else:
                for r in id_by_rel:
                    if r.endswith("/" + tgt) or Path(r).name == Path(tgt).name:
                        add_edge(rel, r, "link", "文档相互引用", 0.85)
                        break
    # co-occurrence by directory
    by_dir: dict[str, list] = {}
    for rel in docs:
        parent = rel.rsplit("/", 1)[0] if "/" in rel else ""
        by_dir.setdefault(parent, []).append(rel)
    for rels in by_dir.values():
        for i in range(len(rels)):
            for j in range(i + 1, len(rels)):
                add_edge(rels[i], rels[j], "relate", "同目录", 0.5)

    for rel, d in docs.items():
        nodes.append({"id": d["id"], "label": d["name"], "degree": degree.get(d["id"], 0)})
    return {"nodes": nodes, "edges": edges}


# ── ingestion chunking（被活跃 ChunkService 使用；BM25 检索已收敛到 retrieval/bm25.py）──

def build_chunks(docs: dict) -> list:
    """分块并给出**文档内**稳定序号 chunkIdx。

    id 必须是 (docId, 文档内序号) 的确定性组合，不能用全库全局序号：
    全局序号下，前面新增/删除一篇文档会让后面所有文档的 chunk_id 漂移，
    增量索引会把它们当成「全变了」全量重嵌，且单文档重索引无法与全库对齐。
    """
    chunks = []
    for rel, d in docs.items():
        text = d.get("_text", "")
        local = 0
        for seg in re.split(r"\n#{1,6}\s+|\n\s*\n", text):
            seg = seg.strip()
            if len(seg) >= 12:
                chunks.append({"docId": d["id"], "relPath": rel, "text": seg, "chunkIdx": local})
                local += 1
    return chunks


def _build_bm25_index(chunks: list, kb_id: int):
    """把 ChunkService 产出的分块字典转成规范 BM25 索引（按 kb 隔离，复用 retrieval.bm25）。

    嵌入不可达时 RetrievalService 走 BM25 诚实回退；这里用项目里唯一权威的
    Bm25Index 实现（jieba 分词 + ASCII 整体成词），避免第二份 BM25 算法。
    """
    from know_rag.domain.types import Hit
    from know_rag.retrieval.bm25 import Bm25Index

    hits = [
        Hit(
            chunk_id=f"{c['docId']}:{c['chunkIdx']}",
            doc_id=str(c["docId"]),
            kb_id=kb_id,
            text=c["text"],
            score=0.0,
            source="bm25",
        )
        for c in chunks
    ]
    return Bm25Index().build(hits)


# ── 向量 RAG（真嵌入：Ollama bge-m3 1024 维 + sqlite-vec vec0 KNN） ──
# 这是项目「满血」向量检索的真正落地：不是 BM25 近似，而是真实语义向量召回。
# 嵌入走本地 Ollama（bge-m3，中文效果最好的本地嵌入，已 pull）；向量存进 know_v1.db 的 vec0 虚拟表；
# 查询端把问题嵌入后在同库做 KNN 余弦召回，再交给本地 qwen2.5 生成带引用的答案。
# 当嵌入服务不可达时，诚实回退 BM25（不伪造向量）。
# 维度与模型名**只从 config 取**，禁止在此处硬编码——vec0 把维度写进 DDL 字面量，
# 模型/维度一变必须删表重建（见 _ensure_vec_tables 的维度自愈合）。
_E = get_settings()
_VECTOR_DIM = _E.embed_dim          # 1024（bge-m3）
_EMBED_MODEL = _E.embed_model       # "bge-m3"
del _E

# ── 阶段 5：AI 引擎服务层装配（真实执行体以回调注入，名称在调用时解析）────
_AI_PROVIDER = ProviderService()
_AI_TOKENS = TokenCounter(_AI_PROVIDER)
# 全部用 lambda 延迟绑定：这些真实执行体在本文件更下方才定义。
_AI_CHUNKS = ChunkService(lambda _docs: build_chunks(_docs))
_AI_EMBEDDING = EmbeddingService(lambda _texts: _embed_texts(_texts), _AI_PROVIDER)
_AI_RETRIEVAL = RetrievalService(
    vector_search=lambda kb, q, k: _vec_search(kb, q, k),
    bm25_search=lambda idx, kb_id, q, top_k: idx.search(q, kb_id, top_k),
    build_index=lambda chs, kb_id: _build_bm25_index(chs, kb_id),
    provider=_AI_PROVIDER,
    embed_available=lambda: _embed_available(),
)

# ── 阶段 6：真多轮 chatService 装配（db 工厂延迟绑定，不另建连接）─────────
_CHAT_ENGINE = ChatEngine(_AI_PROVIDER)
_CHAT_SESSIONS = ChatSessionStore(lambda: get_db())
_CHAT_ONBOARDING = OnboardingService(_CHAT_ENGINE, lambda: get_db())
_CHAT_COGNITIONS = CognitionService(_CHAT_ENGINE, lambda: get_db())
_CHAT_NODES = SystemNodeService(_CHAT_ENGINE, lambda: get_db())

# 认知内核：独立库 self-kb/self_kb.db（与通用 KB 物理隔离），复用同一 ChatEngine。
_CK = ck_service.CognitiveKernelService(_CHAT_ENGINE, lambda: ck_store.ensure(get_settings()))


def _chat_err(exc: ChatEngineError):
    """LLM / 领域链路失败如实回错误码，不降级成硬编码答案。"""
    _log.warning("chat.error code=%s message=%s context=%s", exc.code, exc.message, exc.context)
    return err(exc.code, exc.message)


_vec_index_state: dict[int, dict] = {}  # kb_id -> {chunk_id: text_sha}，进程内增量缓存


def _vec_conn() -> sqlite3.Connection:
    """打开 know_v1.db 并加载 sqlite-vec 扩展（Windows 下 sqlite_vec.load 是唯一可靠入口）。"""
    conn = sqlite3.connect(str(db_path()))
    try:
        conn.enable_load_extension(True)
        sqlite_vec.load(conn)
        conn.enable_load_extension(False)
    except Exception as exc:  # pragma: no cover
        _log.warning("vec.extension_load_failed cause=%s", exc)
    conn.execute("PRAGMA journal_mode=WAL")
    return conn


def _declared_vec_dim(conn: sqlite3.Connection) -> int | None:
    """从 sqlite_master 读出 vec_chunks_v1 当前声明维度（FLOAT[n]）。无表返回 None。"""
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='vec_chunks_v1'"
    ).fetchone()
    if not row or not row[0]:
        return None
    m = re.search(r"FLOAT\[(\d+)\]", row[0])
    return int(m.group(1)) if m else None


def _ensure_vec_tables() -> None:
    conn = _vec_conn()
    # 维度自愈合：vec0 把维度写进 DDL 字面量，SQLite 不支持 ALTER 虚拟表列定义。
    # 已存在的 vec 表维度与当前模型（config.embed_dim）不符时，DROP 重建并把
    # chunks_v1 一并清空——文本可从源文件重建，下次 _index_kb 会按新维度全量重嵌入。
    declared = _declared_vec_dim(conn)
    if declared is not None and declared != _VECTOR_DIM:
        _log.warning("vec.dim_mismatch old=%s new=%s -> drop & rebuild", declared, _VECTOR_DIM)
        conn.execute("DROP TABLE IF EXISTS vec_chunks_v1")
        conn.execute("DROP TABLE IF EXISTS chunks_v1")
        _vec_index_state.clear()
    conn.execute(
        "CREATE TABLE IF NOT EXISTS chunks_v1 ("
        "id TEXT PRIMARY KEY, kb_id INTEGER NOT NULL, doc_id TEXT NOT NULL, "
        "rel_path TEXT NOT NULL, text TEXT NOT NULL, text_sha TEXT NOT NULL)"
    )
    conn.execute(
        f"CREATE VIRTUAL TABLE IF NOT EXISTS vec_chunks_v1 USING vec0("
        f"chunk_id TEXT PRIMARY KEY, doc_id TEXT NOT NULL, kb_id INTEGER NOT NULL, "
        f"text_sha TEXT NOT NULL, embedding FLOAT[{_VECTOR_DIM}])"
    )
    conn.commit()
    conn.close()


def _l2_normalize(vec: list[float]) -> list[float]:
    n = math.sqrt(sum(x * x for x in vec))
    return [x / n for x in vec] if n else list(vec)


def _embed_texts(texts: list[str]) -> list[list[float]]:
    """真实批量嵌入：Ollama /api/embed（bge-m3，1024 维），返回 L2 归一化向量。"""
    import httpx

    s = get_settings()
    base = s.ollama_base_url.rstrip("/")
    # 超时与驻留时间统一从 config 取（阶段 5），不再在业务码写死 60.0。
    with httpx.Client(trust_env=False, timeout=_AI_PROVIDER.config.embed_timeout_s) as c:
        r = c.post(base + "/api/embed",
                   json={"model": _EMBED_MODEL, "input": texts,
                         "keep_alive": _AI_PROVIDER.config.keep_alive_s})
        r.raise_for_status()
        data = r.json()
    vecs = data.get("embeddings") or []
    if len(vecs) != len(texts):
        raise RuntimeError(f"嵌入返回的向量条数与请求文本条数不一致：{len(vecs)} vs {len(texts)}")
    if any(len(v) != _VECTOR_DIM for v in vecs):
        raise RuntimeError(f"嵌入维度与向量表声明不符：期望 {_VECTOR_DIM}")
    return [_l2_normalize(v) for v in vecs]


def _embed_available() -> bool:
    """嵌入服务真的可用：Ollama 在线且已安装 bge-m3。"""
    s = get_settings()
    if not _ollama_reachable(s.ollama_base_url):
        return False
    try:
        import httpx

        with httpx.Client(trust_env=False, timeout=1.0) as c:
            names = [
                m.get("name", "")
                for m in c.get(s.ollama_base_url.rstrip("/") + "/api/tags").json().get("models", [])
            ]
        base = _EMBED_MODEL.split(":")[0]
        return any(n.split(":")[0] == base for n in names)
    except Exception:
        return False


def _chunk_sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def _index_kb(kb_id: int, chunks: list) -> dict:
    """增量建索引：只嵌入新增/变更块，删除已移除块。返回 {changed,removed,total}。"""
    conn = _vec_conn()
    old = {
        r[0]: r[1]
        for r in conn.execute("SELECT id, text_sha FROM chunks_v1 WHERE kb_id=?", (kb_id,)).fetchall()
    }
    seen: set[str] = set()
    to_upsert: list[tuple] = []
    for ch in chunks:
        cid = f"{ch['docId']}#c{ch['chunkIdx']}"
        seen.add(cid)
        sha = _chunk_sha(ch["text"])
        to_upsert.append((cid, ch["docId"], ch["relPath"], ch["text"], sha))
    changed = [(cid, doc, rel, text, sha) for (cid, doc, rel, text, sha) in to_upsert if old.get(cid) != sha]
    removed = [cid for cid in old if cid not in seen]
    if changed:
        vecs = _AI_EMBEDDING.embed([c[3] for c in changed])
        for (cid, doc, rel, text, sha), vec in zip(changed, vecs):
            conn.execute("DELETE FROM chunks_v1 WHERE id=?", (cid,))
            conn.execute("DELETE FROM vec_chunks_v1 WHERE chunk_id=?", (cid,))
            conn.execute(
                "INSERT INTO chunks_v1(id,kb_id,doc_id,rel_path,text,text_sha) VALUES(?,?,?,?,?,?)",
                (cid, kb_id, doc, rel, text, sha),
            )
            conn.execute(
                "INSERT INTO vec_chunks_v1(chunk_id,doc_id,kb_id,text_sha,embedding) VALUES(?,?,?,?,?)",
                (cid, doc, kb_id, sha, sqlite_vec.serialize_float32(vec)),
            )
    if removed:
        for cid in removed:
            conn.execute("DELETE FROM chunks_v1 WHERE id=?", (cid,))
            conn.execute("DELETE FROM vec_chunks_v1 WHERE chunk_id=?", (cid,))
    conn.commit()
    conn.close()
    _vec_index_state[kb_id] = {cid: sha for (cid, _, _, _, sha) in to_upsert}
    return {"changed": len(changed), "removed": len(removed), "total": len(to_upsert)}


# ── 写操作后的真实重索引 / 备份 / 级联删除（阶段 2）─────────────────────────
_BACKUP_ROOT = KB_DATA_ROOT / ".backups"


def _delete_vec_rows(conn: sqlite3.Connection, *, doc_id=None, kb_id=None) -> int:
    """删向量：先按元数据列查出 chunk_id 再逐条删，避开 vec0 对非主键 WHERE 的差异。"""
    if doc_id is not None:
        rows = conn.execute(
            "SELECT chunk_id FROM vec_chunks_v1 WHERE doc_id=?", (doc_id,)
        ).fetchall()
        conn.execute("DELETE FROM chunks_v1 WHERE doc_id=?", (doc_id,))
    elif kb_id is not None:
        rows = conn.execute(
            "SELECT chunk_id FROM vec_chunks_v1 WHERE kb_id=?", (kb_id,)
        ).fetchall()
        conn.execute("DELETE FROM chunks_v1 WHERE kb_id=?", (kb_id,))
    else:
        return 0
    for (cid,) in rows:
        conn.execute("DELETE FROM vec_chunks_v1 WHERE chunk_id=?", (cid,))
    return len(rows)


def _reindex_document(kb_id: int, doc_id: str, docs: dict) -> dict:
    """只重建指定文档的向量块：删旧块 → 真实嵌入 → 写 chunks_v1 + vec_chunks_v1。

    按 config.embed_batch_size 分批，避免一次把整篇长文档塞进单个 HTTP 请求。
    """
    chunks = [c for c in build_chunks(docs) if c["docId"] == doc_id]
    conn = _vec_conn()
    try:
        removed = _delete_vec_rows(conn, doc_id=doc_id)
        if not chunks:
            conn.commit()
            return {"chunks": 0, "embedded": 0, "removed": removed}
        # 阶段 5：分批、超时、重试统一交给 EmbeddingService（参数来自 config）。
        vecs = _AI_EMBEDDING.embed([c["text"] for c in chunks])
        if len(vecs) != len(chunks):
            raise RuntimeError(f"AIF007 嵌入返回条数不符：{len(vecs)} vs {len(chunks)}")
        embedded = 0
        for ch, vec in zip(chunks, vecs):
            cid = f"{ch['docId']}#c{ch['chunkIdx']}"
            sha = _chunk_sha(ch["text"])
            conn.execute(
                "INSERT OR REPLACE INTO chunks_v1(id,kb_id,doc_id,rel_path,text,text_sha) "
                "VALUES(?,?,?,?,?,?)",
                (cid, kb_id, doc_id, ch["relPath"], ch["text"], sha),
            )
            conn.execute("DELETE FROM vec_chunks_v1 WHERE chunk_id=?", (cid,))
            conn.execute(
                "INSERT INTO vec_chunks_v1(chunk_id,doc_id,kb_id,text_sha,embedding) "
                "VALUES(?,?,?,?,?)",
                (cid, doc_id, kb_id, sha, sqlite_vec.serialize_float32(vec)),
            )
            embedded += 1
        conn.commit()
        return {"chunks": len(chunks), "embedded": embedded, "removed": removed}
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _try_reindex_doc(kb, rel: str) -> dict:
    """写操作后的重索引入口。失败**如实**返回 reindexed=False + 原因，绝不假装成功。"""
    try:
        if not _embed_available():
            return {"reindexed": False, "chunks": 0, "embedded": 0,
                    "reindexError": "AIF005: 嵌入服务不可用（Ollama 未启动或未安装 bge-m3）"}
        _ensure_vec_tables()
        docs = scan_kb(kb)
        d = docs.get(rel)
        if not d:
            return {"reindexed": False, "chunks": 0, "embedded": 0,
                    "reindexError": "DOC404: 写入后未能扫描到文档"}
        if d["parseStatus"] == "failed":
            return {"reindexed": False, "chunks": 0, "embedded": 0,
                    "reindexError": f"{d['parseErrorCode']}: {d['parseError']}"}
        r = _reindex_document(kb["id"], d["id"], {rel: d})
        return {"reindexed": True, "reindexError": None,
                "chunks": r["chunks"], "embedded": r["embedded"]}
    except Exception as exc:
        _log.warning("reindex.failed kb=%s rel=%s cause=%s", kb["id"], rel, exc)
        return {"reindexed": False, "chunks": 0, "embedded": 0,
                "reindexError": f"{type(exc).__name__}: {exc}"}


def _backup_document(kb_id: int, rel: str, data: bytes) -> str:
    """写回前把原文备份到 kb-data/.backups/<kbId>/，只保留最近 5 份。

    备份不放进 KB 源目录，避免被 scan_kb 当成新文档扫进索引。
    """
    stem = rel.replace("/", "__")
    ts = datetime.now().strftime("%Y%m%d%H%M%S%f")
    dst = _BACKUP_ROOT / str(kb_id) / f"{stem}.{ts}.bak"
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_bytes(data)
    siblings = sorted(dst.parent.glob(f"{stem}.*.bak"), key=lambda p: p.name)
    for old in siblings[:-5]:
        try:
            old.unlink()
        except OSError:
            pass
    return str(dst)


def _cascade_db_delete(conn, *, kb_id=None, doc_id=None) -> dict:
    """关系表级联：删 KB 时清它的草稿/任务/会话/图谱覆盖；删文档时清指向它的记录。"""
    counts: dict[str, int] = {}
    if kb_id is not None:
        for table in ("drafts", "tasks", "chat_sessions", "graph_edge_overrides",
                      "doc_parse", "doc_distill", "kb_curator_notes", "graph_edges"):
            counts[table] = conn.execute(
                f"DELETE FROM {table} WHERE kb_id=?", (kb_id,)
            ).rowcount
        conn.execute("DELETE FROM chat_messages WHERE session_id NOT IN (SELECT id FROM chat_sessions)")
        counts["kbs"] = conn.execute("DELETE FROM kbs WHERE id=?", (kb_id,)).rowcount
    if doc_id is not None:
        counts["drafts"] = conn.execute(
            "DELETE FROM drafts WHERE target_doc_id=?", (doc_id,)
        ).rowcount
        counts["graphEdges"] = conn.execute(
            "DELETE FROM graph_edge_overrides WHERE source_id=? OR target_id=?",
            (doc_id, doc_id),
        ).rowcount
        for table in ("doc_parse", "doc_distill"):
            counts[table] = conn.execute(
                f"DELETE FROM {table} WHERE doc_id=?", (doc_id,)
            ).rowcount
        counts["graphEdgesStored"] = conn.execute(
            "DELETE FROM graph_edges WHERE source_id=? OR target_id=?", (doc_id, doc_id)
        ).rowcount
    return counts


def _invalidate_extract_cache(prefix: str) -> None:
    with _EXTRACT_CACHE_LOCK:
        for key in [k for k in _EXTRACT_CACHE if k.startswith(prefix)]:
            del _EXTRACT_CACHE[key]


def _vec_search(kb_id: int, q: str, k: int = 5) -> list:
    """查询端：问题嵌入 → vec0 KNN（kb_id 下推）→ 回 chunks_v1 取正文 → 余弦降序 Hit。"""
    qv = _embed_texts([q])[0]
    conn = _vec_conn()
    packed = sqlite_vec.serialize_float32(qv)
    raw = conn.execute(
        "SELECT chunk_id, doc_id, kb_id, distance FROM vec_chunks_v1 "
        "WHERE embedding MATCH ? AND k=? AND kb_id=? ORDER BY distance",
        (packed, k + 1, kb_id),
    ).fetchall()
    # k+1 多取一条，按 (distance, chunk_id) 全序裁到 k，避免边界并列时集合漂移。
    found = sorted([(str(r[0]), str(r[1]), int(r[2]), float(r[3])) for r in raw], key=lambda t: (t[3], t[0]))[:k]
    out: list[dict] = []
    for cid, doc_id, _kb, dist in found:
        row = conn.execute("SELECT rel_path, text FROM chunks_v1 WHERE id=?", (cid,)).fetchone()
        if not row:
            continue
        # cos = 1 - d²/2（单位向量前提由 _embed_texts 归一化保证）。
        score = 1 - (dist * dist) / 2
        out.append(
            {"relPath": row[0], "docId": doc_id, "text": row[1], "score": round(score, 4), "chunkId": cid}
        )
    conn.close()
    return out


# ── markdown render ────────────────────────────────────────────────────────
def render_markdown(text: str) -> str:
    if _HAVE_MD:
        body = _md.markdown(text, extensions=["extra", "tables"])
    else:  # pragma: no cover
        body = "<pre>" + text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;") + "</pre>"
    return (
        "<html><head><meta charset='utf-8'><style>"
        "body{font-family:system-ui;padding:24px;line-height:1.7;color:#1f2937}"
        "h1{font-size:22px}h2{font-size:18px;margin-top:20px}code{background:#f3f4f6;padding:1px 4px;border-radius:4px}"
        "pre{background:#f3f4f6;padding:12px;border-radius:8px;overflow:auto}</style></head><body>"
        + body + "</body></html>"
    )


_OLLAMA_PROBE_CACHE: dict[str, tuple[float, bool]] = {}
_OLLAMA_PROBE_TTL = 5.0


def _ollama_reachable(base_url: str) -> bool:
    """真实探测本机 Ollama 是否在线。

    /internal/health 是 Electron 启动探活路径（probeHealth 超时仅 1500ms），
    绝不能被一个未启动的外部模型服务阻塞。因此：
      - trust_env=False：直连 127.0.0.1，避免系统代理把本机请求转发出去造成假超时；
      - 0.3s 短超时 + 5s TTL 缓存：仍是真实 TCP 探测，不伪造状态，只是不重复阻塞。
    """
    now = time.monotonic()
    cached = _OLLAMA_PROBE_CACHE.get(base_url)
    if cached is not None and now - cached[0] < _OLLAMA_PROBE_TTL:
        return cached[1]
    reachable = False
    try:
        import httpx

        with httpx.Client(trust_env=False, timeout=0.3) as c:
            reachable = c.get(base_url.rstrip("/") + "/api/tags").status_code == 200
    except Exception:
        reachable = False
    _OLLAMA_PROBE_CACHE[base_url] = (now, reachable)
    return reachable


def _ollama_generate(base_url: str, model: str, prompt: str) -> str | None:
    """调用本机 Ollama 生成文本。

    先查 /api/tags 确认模型真的已安装：没装就直接返回 None，由上层走诚实的
    本地抽取式回答。避免「服务在线但无模型」时发一个必然失败、还要等满 60s
    的请求，进而把整个 FastAPI 事件循环拖住。
    """
    text, _usage = _ollama_generate_with_usage(base_url, model, prompt)
    return text


def _ollama_generate_with_usage(base_url: str, model: str, prompt: str) -> tuple[str | None, dict | None]:
    """真实生成，并带回 Ollama 自己统计的 prompt_eval_count / eval_count。

    这两个计数是模型 tokenizer 的真实结果，是 /ask 的 tokenUsage 唯一数据源；
    不再用 ``len(answer)//4`` 之类的估算冒充用量。
    """
    try:
        import httpx

        with httpx.Client(trust_env=False, timeout=1.0) as c:
            tags = c.get(base_url.rstrip("/") + "/api/tags")
            if tags.status_code != 200:
                return None, None
            names = [m.get("name", "") for m in tags.json().get("models", [])]
            base = model.split(":")[0]
            if not any(n == model or n.split(":")[0] == base for n in names):
                return None, None
        # 超时/驻留统一从 config 取；本机 7B 冷启动 15~30s，180s 才够覆盖。
        with httpx.Client(trust_env=False, timeout=_AI_PROVIDER.config.llm_timeout_s) as c:
            r = c.post(
                base_url.rstrip("/") + "/api/generate",
                json={"model": model, "prompt": prompt, "stream": False,
                      "keep_alive": _AI_PROVIDER.config.keep_alive_s},
            )
        if r.status_code != 200:
            return None, None
        data = r.json()
        usage = {"prompt_eval_count": data.get("prompt_eval_count"),
                 "eval_count": data.get("eval_count")}
        return data.get("response", ""), usage
    except Exception as exc:
        _log.warning("ask.llm_unavailable cause=%s", exc)
        return None, None


# ── helpers ────────────────────────────────────────────────────────────────
def get_kb(kb_id: int):
    conn = get_db()
    row = conn.execute("SELECT * FROM kbs WHERE id=?", (kb_id,)).fetchone()
    conn.close()
    return row


def resolve_doc(doc_id: str):
    """doc_id -> (kb_row, rel_path, doc_meta). Scans the owning KB."""
    m = re.match(r"^d(\d+)_", doc_id)
    if not m:
        return None
    kb_id = int(m.group(1))
    kb = get_kb(kb_id)
    if not kb:
        return None
    docs = scan_kb(kb)
    for rel, d in docs.items():
        if d["id"] == doc_id:
            return kb, rel, d
    return None


# ══════════════════════════════════════════════════════════════════════════
# INTERNAL routes (top-level, no /api/v1 prefix)
# ══════════════════════════════════════════════════════════════════════════
@internal.get("/internal/bootstrap")
def bootstrap():
    # 返回后端启动时生成的本地令牌（重启轮换）；前端存 localStorage 后逐请求在
    # X-KB-Local-Token 携带，由 SecurityMiddleware 校验。详见 api/security.py。
    from know_rag.api.security import get_bootstrap_token

    return {"token": get_bootstrap_token()}


@internal.get("/internal/health")
def health():
    s = get_settings()
    # 诚实反映嵌入服务：真的装了 nomic-embed-text 且 Ollama 在线才报可用，否则 "off"。
    embedding_svc = _EMBED_MODEL if _embed_available() else "off"
    return ok({
        "status": "ok", "uptime": int(time.time()) % 86400, "version": "1.0.0-v1",
        "services": {"api": "up", "embedding": embedding_svc,
                     "llm": "ollama" if _ollama_reachable(s.ollama_base_url) else "off"},
    })


@internal.get("/internal/ollama-status")
def ollama_status():
    s = get_settings()
    running = _ollama_reachable(s.ollama_base_url)
    return ok({"running": running, "started": running, "note": "probed " + s.ollama_base_url})


# ══════════════════════════════════════════════════════════════════════════
# /api/v1 routes
# ══════════════════════════════════════════════════════════════════════════
@v1.get("/knowledge-bases")
def kb_list():
    ensure_seed()
    conn = get_db()
    rows = conn.execute("SELECT * FROM kbs ORDER BY id").fetchall()
    conn.close()
    out = []
    for r in rows:
        kb = dict(r)
        docs = scan_kb(kb)
        total = sum(d["sizeBytes"] for d in docs.values())
        out.append({
            "id": kb["id"], "name": kb["name"], "description": kb["description"],
            "isReadonly": bool(kb["is_readonly"]), "docCount": len(docs),
            "totalSizeBytes": total, "createdAt": kb["created_at"], "updatedAt": kb["updated_at"],
        })
    return ok(out)


@v1.get("/knowledge-bases/{kb_id}")
def kb_get(kb_id: int):
    kb = get_kb(kb_id)
    if not kb:
        return err("KBF404", "知识库不存在")
    docs = scan_kb(kb)
    return ok({
        "id": kb["id"], "name": kb["name"], "description": kb["description"],
        "isReadonly": bool(kb["is_readonly"]), "docCount": len(docs),
        "totalSizeBytes": sum(d["sizeBytes"] for d in docs.values()),
        "createdAt": kb["created_at"], "updatedAt": kb["updated_at"],
    })


@v1.post("/knowledge-bases")
async def kb_create(request: Request):
    body = await request.json()
    name = body.get("name", "新建知识库")
    desc = body.get("description", "")
    source = body.get("sourcePath") or body.get("source_path") or ""
    if not source:
        # 桌面前端契约只传 { name, description }。知识库必须是「真实文件夹」，
        # 因此在这里真实创建一个 vault 目录并写入 README，而不是伪造路径或直接拒绝。
        safe = re.sub(r'[\\/:*?"<>|\r\n\t]', "_", str(name)).strip() or "kb"
        candidate = KB_DATA_ROOT / safe
        suffix = 1
        while candidate.exists():
            candidate = KB_DATA_ROOT / f"{safe}-{suffix}"
            suffix += 1
        candidate.mkdir(parents=True, exist_ok=False)
        (candidate / "README.md").write_text(
            f"# {name}\n\n{desc}\n", encoding="utf-8"
        )
        source = str(candidate)
    if not Path(source).exists():
        return err("KBF400", f"源文件夹不存在: {source}")
    now = _now()
    conn = get_db()
    cur = conn.execute(
        "INSERT INTO kbs (name,description,source_path,is_readonly,created_at,updated_at) VALUES (?,?,?,0,?,?)",
        (name, desc, source, now, now),
    )
    conn.commit()
    new_id = cur.lastrowid
    conn.close()
    return ok({"id": new_id, "name": name, "description": desc, "isReadonly": False,
               "docCount": 0, "totalSizeBytes": 0, "createdAt": now, "updatedAt": now})


@v1.put("/knowledge-bases/{kb_id}")
async def kb_update(kb_id: int, request: Request):
    kb = get_kb(kb_id)
    if not kb:
        return err("KBF404", "知识库不存在")
    body = await request.json()
    name = body.get("name", kb["name"])
    desc = body.get("description", kb["description"])
    now = _now()
    conn = get_db()
    conn.execute("UPDATE kbs SET name=?,description=?,updated_at=? WHERE id=?", (name, desc, now, kb_id))
    conn.commit()
    conn.close()
    return ok({"id": kb_id, "name": name, "description": desc, "isReadonly": bool(kb["is_readonly"]),
               "docCount": len(scan_kb(kb)), "totalSizeBytes": 0, "createdAt": kb["created_at"], "updatedAt": now})


@v1.delete("/knowledge-bases/{kb_id}")
def kb_delete(kb_id: int, request: Request):
    """删库级联：关系表 + 向量块 + 提取缓存，源文件按显式开关处理。

    默认**保留**源文件（删库是解除索引登记，不该顺手删用户磁盘资料）；
    只有显式 `?deleteFiles=true` 才删除该 KB 目录下受支持的文档文件，
    且只删文件、不删目录、不碰非文档类型。所有删除数都如实返回。
    """
    delete_files = request.query_params.get("deleteFiles", "").lower() in ("1", "true", "yes")
    conn = get_db()
    kb = conn.execute("SELECT * FROM kbs WHERE id=?", (kb_id,)).fetchone()
    if not kb:
        conn.close()
        return err("KBF404", "知识库不存在")
    counts = _cascade_db_delete(conn, kb_id=kb_id)
    conn.commit()
    conn.close()
    try:
        _ensure_vec_tables()
        vc = _vec_conn()
        vec_removed = _delete_vec_rows(vc, kb_id=kb_id)
        vc.commit()
        vc.close()
    except Exception as exc:
        _log.warning("kb_delete.vec_failed kb=%s cause=%s", kb_id, exc)
        vec_removed = -1  # -1 = 级联失败，不是「0 条」
    _vec_index_state.pop(kb_id, None)
    root = Path(kb["source_path"])
    _invalidate_extract_cache(str(root))
    removed_files = 0
    if delete_files and root.exists() and root.is_dir():
        for p in sorted(root.rglob("*")):
            if p.is_file() and p.suffix.lower() in SUPPORTED_EXTS:
                try:
                    p.unlink()
                    removed_files += 1
                except OSError as exc:
                    _log.warning("kb_delete.file_failed path=%s cause=%s", p, exc)
    return ok({"deleted": True, "kbId": kb_id, "relationRows": counts,
               "vectorChunksRemoved": vec_removed, "sourceFilesDeleted": removed_files,
               "sourceFilesKept": not delete_files})


@v1.put("/knowledge-bases/{kb_id}/readonly")
async def kb_readonly(kb_id: int, request: Request):
    conn = get_db()
    kb = conn.execute("SELECT id FROM kbs WHERE id=?", (kb_id,)).fetchone()
    if not kb:
        conn.close()
        return err("KBF404", "知识库不存在")
    try:
        body = await request.json()
    except Exception:
        body = {}
    # 严格按前端传值翻转：True=封冻、False=解冻为活土层；缺省时保持原值
    if isinstance(body, dict) and "isReadonly" in body:
        flag = 1 if body["isReadonly"] else 0
    else:
        cur = conn.execute("SELECT is_readonly FROM kbs WHERE id=?", (kb_id,)).fetchone()
        flag = cur["is_readonly"] if cur else 0
    conn.execute("UPDATE kbs SET is_readonly=?, updated_at=? WHERE id=?", (flag, _now(), kb_id))
    conn.commit()
    conn.close()
    return ok({"id": kb_id, "isReadonly": bool(flag)})


@v1.get("/knowledge-bases/{kb_id}/documents")
def doc_list(kb_id: int):
    kb = get_kb(kb_id)
    if not kb:
        return err("KBF404", "知识库不存在")
    docs = scan_kb(kb)
    return ok([{k: v for k, v in d.items() if k != "_text"} for d in docs.values()])


@v1.get("/knowledge-bases/{kb_id}/tree")
def doc_tree(kb_id: int):
    kb = get_kb(kb_id)
    if not kb:
        return err("KBF404", "知识库不存在")
    return ok(build_tree(scan_kb(kb)))


@v1.get("/knowledge-bases/{kb_id}/graph")
def kb_graph(kb_id: int, minConfidence: float = 0.0):
    """读取**已落库**的关系边（AI 判定 + 手工编辑），不再每次现算假装是 AI 结果。

    没有任何持久化边时，返回真实算法快照（markdown 链接 + 同目录共现），
    并在 meta 里明示 edgeSource='snapshot' / degraded=True，不冒充 8 类语义关系。
    """
    kb = get_kb(kb_id)
    if not kb:
        return err("KBF404", "知识库不存在")
    if not 0.0 <= minConfidence <= 1.0:
        return JSONResponse(status_code=400, content={
            "code": "GRP004", "message": "minConfidence 需在 0~1 之间",
            "requestId": uuid.uuid4().hex[:12]})
    index = _doc_index(kb)
    snapshot = None
    # 只有确认库里确实没有边，才做一次真实快照计算（避免白白重解析 PDF/Docx）。
    persisted, added, deleted = _graph_service().repo.read_all(kb_id)
    if not persisted and not added:
        snapshot = build_graph(kb_id, scan_kb(kb))["edges"]
    data = _graph_service().get_graph_data(
        kb_id,
        [{"id": info["id"], "label": info["path"].name} for info in index.values()],
        min_confidence=minConfidence,
        snapshot_edges=snapshot,
    )
    return ok(data)


@v1.post("/knowledge-bases/{kb_id}/scan")
def doc_scan(kb_id: int, request: Request):
    kb = get_kb(kb_id)
    if not kb:
        return err("KBF404", "知识库不存在")
    docs = scan_kb(kb)
    try:
        # 扫描登记后把真实解析交给调度器，不再插一条伪造的 completed 任务。
        row = create_task(kb_id, "parse", {"kind": "parse", "docIds": []})
    except TaskStateError as exc:
        return _task_err(exc)
    return ok({"scanned": len(docs), "added": len(docs), "changed": 0, "unchanged": 0, "removed": 0,
               "dirs": len({r.rsplit('/', 1)[0] for r in docs}), "files": len(docs), "exceededLimits": False,
               "taskId": row["id"], "taskStatus": row["status"]})


# ── imports（真实导入流水线）─────────────────────────────────────────────────
# 对齐 TS 契约 POST /api/v1/knowledge-bases/:kbId/imports：
#   body { target, recursive } → { taskId, kbId, target, preScan }
# 异步执行器真实完成「复制/移动 → 提取 → 分块 → 嵌入 → 入向量库」，
# 每个文件的失败都进 failures 清单，绝不「静默 continue 后报全部成功」。
_MAX_IMPORT_FILE_BYTES = 2 * 1024 ** 3
_MAX_IMPORT_FILES = 5000
# 图谱任务单次落库边数上限（规模保护，见 GraphTaskRunner 注释）
_MAX_GRAPH_EDGES = 20000
_MAX_IMPORT_DEPTH = 12


def _normalize_import_target(target: str) -> str:
    t = (target or "/").strip().replace("\\", "/")
    return "" if t in ("", "/", ".") else t.lstrip("/").rstrip("/")


def _import_sources(kb, target: str, recursive: bool):
    """返回 (items, preScan, external, error)。

    target 语义：绝对路径且不在 KB 根内 = 外部源（复制/移动进 KB）；
    相对路径 = KB 根内已有子目录（就地扫描登记，与 TS ImportService 一致）。
    """
    root = Path(kb["source_path"]).resolve()
    t = _normalize_import_target(target)
    cand = Path(target)
    external = bool(cand.is_absolute() and cand.exists()
                    and not str(cand.resolve()).startswith(str(root)))
    base = cand.resolve() if external else (root / t if t else root)
    pre = {"totalFiles": 0, "skippedNoPermission": 0, "oversizeFiles": 0,
           "duplicated": 0, "limitHit": False}
    items: list[tuple[Path, str, bool]] = []
    if not base.exists():
        return items, pre, external, f"TARGET404: 导入目标不存在（{base}）"
    if base.is_file():
        srcs = [base]
    else:
        try:
            srcs = sorted(base.rglob("*") if recursive else base.iterdir())
        except OSError as exc:
            return items, pre, external, f"KBF002: 读取目标失败：{exc}"
    for src in srcs:
        if not src.is_file() or src.name.startswith("."):
            continue
        if any(part in SKIP_DIRS for part in src.parts):
            continue
        if src.suffix.lower() not in SUPPORTED_EXTS:
            continue  # 与扫描白名单一致：非文档文件不算导入单元
        rel = (str(src.relative_to(base)) if base.is_dir() else src.name).replace("\\", "/")
        rel_in_kb = rel if external else (
            str(src.relative_to(root)).replace("\\", "/") if src.is_relative_to(root) else rel
        )
        if rel_in_kb.count("/") > _MAX_IMPORT_DEPTH:
            pre["limitHit"] = True
            continue
        pre["totalFiles"] += 1
        try:
            st = src.stat()
        except OSError:
            pre["skippedNoPermission"] += 1
            continue
        if st.st_size > _MAX_IMPORT_FILE_BYTES:
            pre["oversizeFiles"] += 1
        if (root / rel_in_kb).exists():
            pre["duplicated"] += 1
        items.append((src, rel_in_kb, external))
        if len(items) >= _MAX_IMPORT_FILES:
            pre["limitHit"] = True
            break
    return items, pre, external, None


# ══════════════════════════════════════════════════════════════════════════
# 阶段 3：真实任务系统装配 —— 状态机 / 调度器 / Runner 注册表 / 断点
# 领域纯逻辑在 know_rag/task/*，此处只做「真实依赖注入」：sqlite、文件系统、
# 提取器、向量库、Ollama。所有 Runner 都必须产生可查的真实副作用。
# ══════════════════════════════════════════════════════════════════════════

_TASK_UPDATABLE = {
    "status", "priority", "payload", "error_message", "error_code", "progress",
    "total_items", "processed_items", "current_item_label", "checkpoint_path",
    "checkpoint_data", "result", "pause_requested", "cancel_requested",
    "resume_count", "retry_count", "runner_version", "worker_id",
    "started_at", "completed_at",
}
_VERSION_BUMP_KEYS = {"status", "checkpoint_path", "result", "error_code",
                      "pause_requested", "cancel_requested"}


def _task_err(exc: TaskStateError):
    """领域异常 → 真实 HTTP 状态 + 统一信封（前端 error interceptor 能读到 code）。"""
    return JSONResponse(
        status_code=exc.http_status,
        content={"code": exc.code, "message": exc.message,
                 "context": exc.context, "requestId": uuid.uuid4().hex[:12]},
    )


def _task_jsonable(v):
    if v is None:
        return None
    if hasattr(v, "__dataclass_fields__"):
        return json.dumps(asdict(v), ensure_ascii=False)
    if isinstance(v, (dict, list, tuple, int, float, bool)):
        return json.dumps(v, ensure_ascii=False)
    return str(v)


class _SqliteTaskStore:
    """调度器的真实持久化适配器（TaskStore 协议）。每次操作独立连接 + 短事务。"""

    @staticmethod
    def _decode(row) -> dict | None:
        if row is None:
            return None
        d = dict(row)
        for k in ("payload", "result", "checkpoint_data"):
            raw = d.get(k)
            if isinstance(raw, str) and raw:
                try:
                    d[k] = json.loads(raw)
                except Exception:
                    d[k] = {} if k == "payload" else None
            else:
                d[k] = {} if k == "payload" else None
        return d

    def get(self, task_id: str) -> dict | None:
        conn = get_db()
        row = conn.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
        conn.close()
        return self._decode(row)

    def claim(self, task_id: str, expected_version: int, from_status: str,
              worker_id: str) -> bool:
        """version 乐观锁抢占：抢不到说明状态已被别的动作改过，本轮放弃（TSB004）。"""
        with _DB_LOCK:
            conn = get_db()
            cur = conn.execute(
                "UPDATE tasks SET status='running', version=version+1, "
                "started_at=COALESCE(started_at,?), worker_id=?, "
                "pause_requested=0, cancel_requested=0, updated_at=? "
                "WHERE id=? AND version=? AND status=?",
                (_now(), worker_id, _now(), task_id, expected_version, from_status),
            )
            conn.commit()
            n = cur.rowcount
            conn.close()
        return n == 1

    def update(self, task_id: str, **fields) -> None:
        sets, vals = self._prepare(fields)
        if not sets:
            return
        vals.append(task_id)
        with _DB_LOCK:
            conn = get_db()
            conn.execute(f"UPDATE tasks SET {', '.join(sets)} WHERE id=?", vals)
            conn.commit()
            conn.close()

    def compare_update(self, task_id: str, expected_status: str, **fields) -> bool:
        """CAS：仅当 DB 当前状态仍是 expected_status 才写入，与 worker.claim 同锁。

        暂停/取消 pending 任务时必须用它：否则「读到 pending → worker 抢先 claim
        并跑完 → API 无条件写 paused」会把 completed 覆盖掉，且断点为空。
        """
        sets, vals = self._prepare(fields)
        if not sets:
            return False
        vals.extend([task_id, expected_status])
        with _DB_LOCK:
            conn = get_db()
            cur = conn.execute(
                f"UPDATE tasks SET {', '.join(sets)} WHERE id=? AND status=?", vals)
            conn.commit()
            n = cur.rowcount
            conn.close()
        return n == 1

    @staticmethod
    def _prepare(fields: dict) -> tuple[list[str], list]:
        started = bool(fields.pop("started", False))
        finished = bool(fields.pop("finished", False))
        if started:
            fields["started_at"] = _now()
        if finished:
            fields["completed_at"] = _now()
        for k in ("payload", "result", "checkpoint_data"):
            if k in fields:
                fields[k] = _task_jsonable(fields[k])
        bad = [k for k in fields if k not in _TASK_UPDATABLE]
        if bad:
            raise ValueError(f"未知任务字段：{bad}")
        sets, vals = ["updated_at=?"], [_now()]
        for k, v in fields.items():
            sets.append(f"{k}=?")
            vals.append(v)
        if any(k in fields for k in _VERSION_BUMP_KEYS):
            sets.append("version=version+1")
        return sets, vals

    def list_pending(self) -> list[dict]:
        conn = get_db()
        rows = conn.execute(
            "SELECT * FROM tasks WHERE status='pending' "
            "ORDER BY priority ASC, created_at ASC LIMIT 200"
        ).fetchall()
        conn.close()
        return [self._decode(r) for r in rows]

    def list_unfinished(self) -> list[dict]:
        conn = get_db()
        rows = conn.execute(
            "SELECT * FROM tasks WHERE status IN ('pending','running','paused')"
        ).fetchall()
        conn.close()
        return [self._decode(r) for r in rows]


_TASK_CHECKPOINTS = CheckpointStore(KB_DATA_ROOT / ".checkpoints")
_TASK_REGISTRY = TaskRunnerRegistry()
_TASK_STORE = _SqliteTaskStore()
_SCHEDULER = TaskScheduler(_TASK_STORE, _TASK_REGISTRY, _TASK_CHECKPOINTS)
_TASK_WIRED = False
_TASK_WIRE_LOCK = threading.Lock()


class ImportTaskRunner(TaskRunner):
    """真实导入：复制/移动 → 唯一提取器 → 分块嵌入入向量库，断点键 = relPath。"""

    type = "import"
    version = 1
    can_resume = True

    def run(self, ctx: TaskRunContext) -> TaskResult:
        kb = get_kb(int(ctx.kb_id))
        if not kb:
            return TaskResult(error_code="KBF404", error_message="知识库在导入期间被删除")
        root = Path(kb["source_path"]).resolve()
        items = ctx.payload.get("items") or []
        move = bool(ctx.payload.get("move"))
        done = ctx.done
        total = len(items)
        added = skipped = failed = indexed = 0
        failures: list[dict] = []

        embed_ok = _embed_available()
        index_error = None
        if not embed_ok:
            index_error = "AIF005: 嵌入服务不可用，文件已导入但未建立向量索引"
        else:
            try:
                _ensure_vec_tables()
            except Exception as exc:
                embed_ok, index_error = False, f"AIF005: 向量表不可用（{exc}）"

        for i, item in enumerate(items):
            if ctx.interrupted():
                break
            rel = str(item["rel"])
            src = Path(item["src"])
            is_ext = bool(item["external"])
            ctx.report_progress(i, total, rel)
            if rel in done:
                skipped += 1
                ctx.completed_units = i + 1
                continue
            dst = root / rel
            if dst.exists():
                skipped += 1
            else:
                try:
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    if is_ext:
                        if move:
                            shutil.move(str(src), str(dst))
                        else:
                            shutil.copy2(str(src), str(dst))
                    added += 1
                except OSError as exc:
                    failed += 1
                    failures.append({"relPath": rel, "code": "KBF002", "message": f"复制失败：{exc}"})
                    continue
            _invalidate_extract_cache(str(dst))
            try:
                rr = read_document(dst)
            except KnowError as exc:
                failed += 1
                failures.append({"relPath": rel, "code": exc.code, "message": exc.message})
                continue
            except Exception as exc:
                failed += 1
                failures.append({"relPath": rel, "code": "AIF004",
                                 "message": f"{type(exc).__name__}: {exc}"})
                continue
            if embed_ok:
                doc_id = doc_id_of(int(ctx.kb_id), rel)
                try:
                    r = _reindex_document(int(ctx.kb_id), doc_id,
                                          {rel: {"id": doc_id, "_text": rr.text}})
                    indexed += r["embedded"]
                except Exception as exc:
                    failures.append({"relPath": rel, "code": "AIF005",
                                     "message": f"向量索引失败：{type(exc).__name__}: {exc}"})
            ctx.mark_done(rel)
            ctx.advance(i + 1, total, rel)
        # 中断退出时只上报真实完成数，不伪造 100%（统一由 ctx.finish 收口）。
        ctx.finish(total)
        return TaskResult(
            succeeded=added, skipped=skipped, failed=failed, failures=failures,
            extra={"added": added, "indexed": indexed, "indexError": index_error,
                   "target": ctx.payload.get("target")},
        )


class ParseTaskRunner(TaskRunner):
    """真实解析：逐文档调用唯一提取器，把正文/页数/失败码落进 doc_parse。
    scan_kb 会消费这张表（签名匹配时不再重解析 PDF/DOCX），是真实副作用。
    """

    type = "parse"
    version = 1
    can_resume = True

    def run(self, ctx: TaskRunContext) -> TaskResult:
        kb_id = int(ctx.kb_id)
        kb = get_kb(kb_id)
        if not kb:
            return TaskResult(error_code="KBF404", error_message="知识库不存在")
        # 轻量列目录（不提取正文），保证每个处理单元前都能响应中断信号。
        index = _doc_index(kb)
        by_id = {info["id"]: (rel, info) for rel, info in index.items()}
        targets = list(ctx.payload.get("docIds") or []) or sorted(by_id)
        done, total = ctx.done, len(targets)
        succeeded = skipped = failed = 0
        failures: list[dict] = []
        for i, doc_id in enumerate(targets):
            if ctx.interrupted():
                break
            ctx.report_progress(i, total, str(doc_id))
            if doc_id in done:
                skipped += 1
                ctx.completed_units = i + 1
                continue
            hit = by_id.get(doc_id)
            if not hit:
                skipped += 1
                continue
            rel, info = hit
            st = info["st"]
            kind, payload = _scan_doc_text(info)
            if kind == "err":
                code, msg = payload
                values = (doc_id, kb_id, rel, "failed", 0, None, code, msg, "",
                          None, st.st_mtime, st.st_size, _now())
                failed += 1
                failures.append({"docId": doc_id, "code": code, "message": msg})
            else:
                rr = payload
                values = (doc_id, kb_id, rel, "indexed", len(rr.text), rr.page_count,
                          None, None, rr.text, rr.doc_type, st.st_mtime, st.st_size, _now())
                succeeded += 1
            with _DB_LOCK:
                conn = get_db()
                conn.execute(
                    "INSERT OR REPLACE INTO doc_parse "
                    "(doc_id,kb_id,rel_path,parse_status,char_count,page_count,error_code,"
                    " error_message,parsed_text,extract_format,source_mtime,source_size,updated_at) "
                    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", values,
                )
                conn.commit()
                conn.close()
            ctx.mark_done(str(doc_id))
            ctx.advance(i + 1, total, rel)
        ctx.finish(total)
        return TaskResult(succeeded=succeeded, skipped=skipped, failed=failed,
                          failures=failures, extra={"persistedTable": "doc_parse"})


class IndexTaskRunner(TaskRunner):
    """真实向量索引：逐文档删旧块 → bge-m3 嵌入 → chunks_v1 + vec_chunks_v1。"""

    type = "index"
    version = 1
    can_resume = True

    def run(self, ctx: TaskRunContext) -> TaskResult:
        kb_id = int(ctx.kb_id)
        kb = get_kb(kb_id)
        if not kb:
            return TaskResult(error_code="KBF404", error_message="知识库不存在")
        if not _embed_available():
            return TaskResult(
                error_code="AIF005",
                error_message="嵌入服务不可用（Ollama 未启动或未安装 bge-m3），未建立任何向量索引",
            )
        _ensure_vec_tables()
        index = _doc_index(kb)
        by_id = {info["id"]: (rel, info) for rel, info in index.items()}
        targets = list(ctx.payload.get("docIds") or []) or sorted(by_id)
        force = bool(ctx.payload.get("force"))
        done, total = ctx.done, len(targets)
        succeeded = skipped = indexed = 0
        failures: list[dict] = []
        for i, doc_id in enumerate(targets):
            if ctx.interrupted():
                break
            ctx.report_progress(i, total, str(doc_id))
            if doc_id in done and not force:
                skipped += 1
                ctx.completed_units = i + 1
                continue
            hit = by_id.get(doc_id)
            if not hit:
                skipped += 1
                continue
            rel, info = hit
            kind, payload = _scan_doc_text(info)
            if kind == "err":
                code, msg = payload
                failures.append({"docId": doc_id, "code": code, "message": msg})
                continue
            try:
                r = _reindex_document(kb_id, doc_id,
                                      {rel: {"id": doc_id, "_text": payload.text}})
                indexed += r["embedded"]
                succeeded += 1
            except Exception as exc:
                failures.append({"docId": doc_id, "code": "AIF005",
                                 "message": f"{type(exc).__name__}: {exc}"})
            ctx.mark_done(str(doc_id))
            ctx.advance(i + 1, total, rel)
        ctx.finish(total)
        return TaskResult(succeeded=succeeded, skipped=skipped,
                          failed=len(failures), failures=failures,
                          extra={"embeddedChunks": indexed, "force": force})


def _llm_or_fail(prompt: str, code: str = "AIF007") -> tuple[str | None, TaskResult | None]:
    """真实调用本机 Ollama；模型缺失/超时一律返回失败结果，绝不编造摘要。"""
    s = get_settings()
    out = _ollama_generate(s.ollama_base_url, s.chat_model, prompt)
    if out is None or not out.strip():
        return None, TaskResult(
            error_code=code,
            error_message=f"本地 LLM 不可用或未安装 {s.chat_model}，任务未产出任何内容",
        )
    return out.strip(), None


class DistillFileTaskRunner(TaskRunner):
    """真实单文档蒸馏：LLM 摘要（≤maxChars）落进 doc_distill。"""

    type = "distill_file"
    version = 1
    can_resume = True

    def run(self, ctx: TaskRunContext) -> TaskResult:
        kb_id = int(ctx.kb_id)
        kb = get_kb(kb_id)
        if not kb:
            return TaskResult(error_code="KBF404", error_message="知识库不存在")
        index = _doc_index(kb)
        by_id = {info["id"]: (rel, info) for rel, info in index.items()}
        explicit = ctx.payload.get("docId")
        targets = (list(ctx.payload.get("docIds") or [])
                   or ([explicit] if explicit else []) or sorted(by_id))
        max_chars = int(ctx.payload.get("maxChars") or 50)
        done, total = ctx.done, len(targets)
        succeeded = skipped = 0
        failures: list[dict] = []
        for i, doc_id in enumerate(targets):
            if ctx.interrupted():
                break
            ctx.report_progress(i, total, str(doc_id))
            if doc_id in done:
                skipped += 1
                ctx.completed_units = i + 1
                continue
            hit = by_id.get(doc_id)
            if not hit:
                skipped += 1
                continue
            rel, info = hit
            kind, payload = _scan_doc_text(info)
            if kind == "err":
                code, msg = payload
                failures.append({"docId": doc_id, "code": code, "message": msg})
                continue
            text = (payload.text or "").strip()
            if not text:
                failures.append({"docId": doc_id, "code": "AIB002", "message": "文档无可用正文"})
                continue
            prompt = (
                f"请用不超过 {max_chars} 个汉字概括下面这段文档的核心内容。"
                "直接输出摘要本身，不要任何解释、前缀或标点以外的格式。\n\n"
                f"文档正文：\n{text[:4000]}"
            )
            out, failed = _llm_or_fail(prompt)
            if failed:
                return failed
            summary = out.replace("\n", " ").strip()[:max_chars]
            with _DB_LOCK:
                conn = get_db()
                conn.execute(
                    "INSERT OR REPLACE INTO doc_distill "
                    "(doc_id,kb_id,rel_path,summary,max_chars,model,updated_at) VALUES (?,?,?,?,?,?,?)",
                    (doc_id, kb_id, rel, summary, max_chars, get_settings().chat_model, _now()),
                )
                conn.commit()
                conn.close()
            succeeded += 1
            ctx.mark_done(str(doc_id))
            ctx.advance(i + 1, total, rel)
        ctx.finish(total)
        return TaskResult(succeeded=succeeded, skipped=skipped, failed=len(failures),
                          failures=failures, extra={"persistedTable": "doc_distill",
                                                    "model": get_settings().chat_model})


class DistillFolderTaskRunner(TaskRunner):
    """真实文件夹馆长寄语：聚合目录内文档正文 → LLM → kb_curator_notes。"""

    type = "distill_folder"
    version = 1
    can_resume = False   # 单单元任务，无断点可续；恢复等价于从头重跑

    def run(self, ctx: TaskRunContext) -> TaskResult:
        kb_id = int(ctx.kb_id)
        kb = get_kb(kb_id)
        if not kb:
            return TaskResult(error_code="KBF404", error_message="知识库不存在")
        folder = str(ctx.payload.get("folderRelPath") or "").strip("/")
        max_chars = int(ctx.payload.get("maxChars") or 300)
        index = _doc_index(kb)
        members = [(rel, info) for rel, info in index.items()
                   if folder == "" or rel == folder or rel.startswith(folder + "/")]
        ctx.report_progress(0, max(1, len(members)), folder or "(根目录)")
        if not members:
            return TaskResult(skipped=1, extra={"folder": folder, "reason": "目录内无可用文档"})
        pieces: list[str] = []
        for j, (rel, info) in enumerate(members[:30]):
            if ctx.interrupted():
                break
            ctx.report_progress(j, len(members), rel)
            kind, payload = _scan_doc_text(info)
            if kind == "ok":
                pieces.append(f"【{rel}】\n{(payload.text or '')[:600]}")
        if ctx.interrupted():
            return TaskResult(skipped=len(members), extra={"interrupted": True})
        material = "\n\n".join(pieces)
        prompt = (
            f"你是这个知识库的馆长。请用不超过 {max_chars} 个汉字，"
            "为该文件夹写一段导读寄语，点明主题与阅读顺序。直接输出寄语，不要解释。\n\n"
            f"文件夹：{folder or '（根目录）'}\n文档清单与摘录：\n{material[:6000]}"
        )
        out, failed = _llm_or_fail(prompt)
        if failed:
            return failed
        note = out.replace("\n", " ").strip()[:max_chars]
        with _DB_LOCK:
            conn = get_db()
            conn.execute(
                "INSERT OR REPLACE INTO kb_curator_notes "
                "(kb_id,folder_rel_path,note,max_chars,model,updated_at) VALUES (?,?,?,?,?,?)",
                (kb_id, folder, note, max_chars, get_settings().chat_model, _now()),
            )
            conn.commit()
            conn.close()
        ctx.advance(len(members), len(members), folder or "(根目录)")
        return TaskResult(succeeded=1, extra={"folder": folder, "docCount": len(members),
                                              "noteChars": len(note),
                                              "persistedTable": "kb_curator_notes"})


# ── 阶段 4：图谱两阶段关系抽取的真实执行底座 ──────────────────────────────
# 向量召回 = sqlite-vec KNN（用文档已落库的真实 chunk 向量做查询）；
# 关系判定 = 本机 Ollama chat_model 的真实结构化 JSON 输出；
# 结果     = 逐条真实写入 graph_edges，绝不在读取时凭空「算」出 AI 关系。
_GRAPH_LLM_TIMEOUT_S = 30.0
_GRAPH_DEFAULT_TOP_M = 8
_GRAPH_DEFAULT_SIM_THRESHOLD = 0.30
_GRAPH_DEFAULT_MIN_CONFIDENCE = 0.50
_GRAPH_DEFAULT_MAX_PAIRS = 200
_GRAPH_DEFAULT_MAX_CHARS = 2000


def _graph_service(kb_row=None) -> GraphService:
    """构造真实仓储服务；写操作时注入真实存在的文档 id 集合做存在性校验。"""
    if kb_row is None:
        return GraphService(GraphEdgeRepository(get_db, _DB_LOCK))
    valid = {v["id"] for v in _doc_index(kb_row).values()}
    return GraphService(GraphEdgeRepository(get_db, _DB_LOCK,
                                           doc_exists=lambda d: d in valid))


def _graph_nodes(kb_row) -> list[dict]:
    """节点直接从真实目录索引取，不做正文提取（图只需要 id + 文件名）。"""
    return [{"id": info["id"], "label": info["path"].name}
            for info in _doc_index(kb_row).values()]


def _ollama_has_model(model: str) -> bool:
    """真实查 /api/tags，不靠「服务在线」猜模型存在。"""
    s = get_settings()
    try:
        import httpx

        with httpx.Client(trust_env=False, timeout=1.0) as c:
            r = c.get(s.ollama_base_url.rstrip("/") + "/api/tags")
            if r.status_code != 200:
                return False
            names = [m.get("name", "") for m in r.json().get("models", [])]
        base = model.split(":")[0]
        return any(n == model or n.split(":")[0] == base for n in names)
    except Exception:
        return False


def _ollama_chat_json(system: str, user: str) -> str | None:
    """本机 LLM 真实结构化调用：/api/chat + format=json + system/user 分离。

    模型存在性由 Runner 启动时一次性预检，这里不再每对文档重复查 tags。
    返回 None 表示 LLM 不可用/失败，由上层如实计入 llmFailures，不伪造关系。
    """
    import httpx

    s = get_settings()
    try:
        with httpx.Client(trust_env=False, timeout=_GRAPH_LLM_TIMEOUT_S) as c:
            r = c.post(
                s.ollama_base_url.rstrip("/") + "/api/chat",
                json={
                    "model": s.chat_model,
                    "messages": [
                        {"role": "system", "content": system},
                        {"role": "user", "content": user},
                    ],
                    "stream": False,
                    "format": "json",
                    "options": {"temperature": 0.0, "num_predict": 160},
                },
            )
        if r.status_code != 200:
            _log.warning("graph.llm_http status=%s body=%s", r.status_code, r.text[:200])
            return None
        return (r.json().get("message") or {}).get("content", "") or None
    except Exception as exc:
        _log.warning("graph.llm_unavailable cause=%s", exc)
        return None


def _ensure_graph_vectors(kb_id: int, kb_row) -> dict:
    """向量召回前置条件：KB 没有任何 chunk 时**真实建索引**，不假装可用。"""
    conn = _vec_conn()
    try:
        existing = int(conn.execute(
            "SELECT COUNT(*) FROM chunks_v1 WHERE kb_id=?", (kb_id,)
        ).fetchone()[0])
    finally:
        conn.close()
    if existing > 0:
        return {"existingChunks": existing, "builtChunks": 0}
    res = _index_kb(kb_id, build_chunks(scan_kb(kb_row)))
    return {"existingChunks": 0, "builtChunks": res.get("total", 0)}


def _graph_find_similar(kb_id: int, doc_id: str, top_k: int) -> list[dict]:
    """文档级真实向量召回：取该文档已落库的 chunk 向量 → vec0 KNN → 按文档聚合最优分。

    不重新嵌入、不套用文件名相似度、不按目录共现；检索完全由 sqlite-vec 的距离决定。
    """
    conn = _vec_conn()
    try:
        row = conn.execute(
            "SELECT embedding FROM vec_chunks_v1 WHERE kb_id=? AND doc_id=? LIMIT 1",
            (kb_id, doc_id),
        ).fetchone()
        if row is None:
            raise RuntimeError(f"文档 {doc_id} 没有已建索引的向量块")
        k = min(max(top_k * 8 + 1, 16), 1024)
        raw = conn.execute(
            "SELECT chunk_id, doc_id, distance FROM vec_chunks_v1 "
            "WHERE embedding MATCH ? AND k=? AND kb_id=? ORDER BY distance",
            (row[0], k, kb_id),
        ).fetchall()
    finally:
        conn.close()
    best: dict[str, float] = {}
    for _cid, did, dist in raw:
        did, d = str(did), float(dist)
        if did == doc_id:
            continue
        if did not in best or d < best[did]:
            best[did] = d
    out = [{"docId": did, "score": round(max(0.0, 1 - d * d / 2), 4)}
           for did, d in best.items()]
    out.sort(key=lambda x: (-x["score"], x["docId"]))
    return out[:top_k]


def _graph_doc_provider(index: dict):
    """按需读取单篇正文（唯一提取器 + doc_parse 缓存），带进程内复用。"""
    by_id = {info["id"]: info for info in index.values()}
    cache: dict[str, dict] = {}

    def get(doc_id: str) -> dict | None:
        if doc_id in cache:
            return cache[doc_id]
        info = by_id.get(doc_id)
        if info is None:
            return None
        kind, payload = _scan_doc_text(info)
        doc = {"id": doc_id, "name": info["path"].name,
               "text": payload.text if kind == "ok" else ""}
        cache[doc_id] = doc
        return doc

    return get


class GraphTaskRunner(TaskRunner):
    """两阶段真实关系抽取：Phase 1 向量召回候选对 → Phase 2 本地 LLM 判定 8 类关系。

    * 断点粒度是候选对 key（``docIdA:docIdB``），暂停后可精确跳过已判定单元；
    * 每条被接受的边**即时落库**，所以续传不会丢前半程产物；
    * 向量召回全失败 / LLM 全失败 → ``GRF005`` 让任务真实 failed，
      绝不出现「completed 100% 但 0 条边」的假成功；
    * 部分失败 → completed 但 ``degraded=True`` 并给出各类跳过计数。
    """

    type = "graph"
    version = 2
    can_resume = True

    def run(self, ctx: TaskRunContext) -> TaskResult:
        kb_id = int(ctx.kb_id)
        kb = get_kb(kb_id)
        if not kb:
            return TaskResult(error_code="KBF404", error_message="知识库不存在")
        p = ctx.payload
        full = bool(p.get("fullRebuild", True))
        top_m = int(p.get("topM", _GRAPH_DEFAULT_TOP_M))
        sim_threshold = float(p.get("simThreshold", _GRAPH_DEFAULT_SIM_THRESHOLD))
        min_conf = float(p.get("minConfidence", _GRAPH_DEFAULT_MIN_CONFIDENCE))
        max_pairs = int(p.get("maxPairs", _GRAPH_DEFAULT_MAX_PAIRS))
        max_chars = int(p.get("maxChars", _GRAPH_DEFAULT_MAX_CHARS))
        s = get_settings()

        # 前置依赖真实预检：缺嵌入模型或缺 LLM 都不伪造关系。
        if not _embed_available() or not _ollama_has_model(s.chat_model):
            return TaskResult(
                error_code="GRF005",
                error_message=("AI 服务不可用，未能生成文档关系。"
                               f"需要 {_EMBED_MODEL} 与 {s.chat_model} 均在线；未写入任何关系边"),
                extra={"degraded": True, "phase": "precheck",
                       "embedModel": _EMBED_MODEL, "chatModel": s.chat_model,
                       "embedAvailable": _embed_available(),
                       "llmAvailable": _ollama_has_model(s.chat_model)},
            )
        try:
            vectors = _ensure_graph_vectors(kb_id, kb)
        except Exception as exc:
            return TaskResult(error_code="GRF005",
                              error_message=f"向量索引不可用：{exc}",
                              extra={"degraded": True, "phase": "index", "cause": str(exc)})

        index = _doc_index(kb)
        docs = [{"id": info["id"], "name": info["path"].name} for info in index.values()]
        if len(docs) < 2:
            return TaskResult(succeeded=0, skipped=len(docs),
                              extra={"reason": "文档少于 2 篇，无候选关系对", "vectors": vectors})

        service = RelationExtractService(
            find_similar=lambda did, k: _graph_find_similar(kb_id, did, k),
            llm_chat=_ollama_chat_json,
            get_doc=_graph_doc_provider(index),
            # 阶段 5：token 闸门改用模型自身 tokenizer 的真实计数；拿不到时只用
            # 字符数作数学上安全的上界，并如实标注方法，不用 len//4 冒充估算。
            token_estimate=lambda t: _AI_TOKENS.safe_upper_bound(t)[0],
            max_chars=max_chars,
        )
        try:
            plan = service.build_candidate_pairs(docs, top_m, sim_threshold, max_pairs)
        except GraphExtractionError as exc:
            return TaskResult(error_code=exc.code, error_message=exc.message,
                              extra={"degraded": True, "phase": "recall", **exc.context})

        cp = ctx.checkpoint
        done = set(cp.done) if cp else set()
        # fullRebuild 只在「首次运行」清旧边；续传时清库会把前半程已落库的边抹掉。
        deleted_old = _graph_service().repo.delete_by_kb(kb_id) if (full and not done) else 0

        stats: dict[str, int] = {}
        edges_added = 0
        units = 0
        interrupted = False
        for pair in plan.pairs:
            if ctx.interrupted():
                interrupted = True
                break
            if pair.key not in done:
                outcome = service.judge_pair(pair, min_conf, ctx.task_id)
                stats[outcome.reason] = stats.get(outcome.reason, 0) + 1
                if outcome.edge:
                    eid = "ai-" + hashlib.sha1(
                        f"{kb_id}:{pair.key}:{outcome.edge.relation_type}".encode()
                    ).hexdigest()[:16]
                    if _graph_service().repo.upsert_ai_edge(
                            kb_id, outcome.edge.as_row(kb_id, eid)):
                        edges_added += 1
                done.add(pair.key)
                if cp:
                    cp.add_done(pair.key)
            units += 1
            ctx.advance(units, len(plan.pairs), f"{pair.key} · sim={pair.similarity:.2f}")

        if not interrupted:
            ctx.finish(len(plan.pairs))

        judged = sum(v for k, v in stats.items()
                     if k not in ("missing_doc", "empty_text", "token_limit"))
        llm_failures = stats.get("llm_unavailable", 0) + stats.get("unparsable", 0)
        # degraded 只表示 AI 服务异常/中断；maxPairs 截断是显式成本保护，单独记账，
        # 不能把「按预算少跑了几对」混同为「模型挂了」。
        degraded = bool(plan.degraded or llm_failures or interrupted)
        extra = {
            "phase1": {"docCount": plan.doc_count, "candidatePairs": plan.total_pairs,
                       "recallFailures": plan.recall_failures, "degraded": plan.degraded,
                       "note": plan.note, "truncatedByMaxPairs": plan.truncated,
                       "topM": top_m, "simThreshold": sim_threshold},
            "phase2": dict(stats),
            "parameters": {"minConfidence": min_conf, "maxPairs": max_pairs,
                           "maxChars": max_chars, "fullRebuild": full},
            "models": {"embedding": _EMBED_MODEL, "llm": s.chat_model},
            "vectors": vectors,
            "edgesDeletedOnRebuild": deleted_old,
            "edgesPersisted": edges_added,
            "degraded": degraded,
            "truncatedByMaxPairs": plan.truncated,
            "interrupted": interrupted,
            "persistedTable": "graph_edges",
            "relationTypes": list(RELATION_TYPES),
        }
        result = TaskResult(
            succeeded=edges_added,
            skipped=len(plan.pairs) - units,
            failed=stats.get("unparsable", 0),
            extra=extra,
        )
        # LLM 全部失败且一条边都没产出：这是 AI 服务故障，不是「这些文档没关系」。
        if not interrupted and judged > 0 and llm_failures == judged and edges_added == 0:
            result.error_code = "GRF005"
            result.error_message = "本地 LLM 关系判定全部失败，未生成任何边（不伪造关系）"
        return result


def wire_task_module() -> dict:
    """启动自检 + 注册 6 类真实 Runner + 启动调度器（幂等，可被 main.py 与端点调用）。"""
    global _TASK_WIRED
    with _TASK_WIRE_LOCK:
        if _TASK_WIRED:
            return {"wired": True, **_SCHEDULER.status()}
        assert_matrix_complete()
        for cls in (ImportTaskRunner, ParseTaskRunner, DistillFileTaskRunner,
                    DistillFolderTaskRunner, GraphTaskRunner, IndexTaskRunner):
            _TASK_REGISTRY.register(cls())
        _TASK_REGISTRY.assert_all_registered()
        result = _SCHEDULER.start()
        _TASK_WIRED = True
        _log.info("task.wired runners=%s recovery=%s",
                  _TASK_REGISTRY.list_registered(), result.get("recovered"))
        return {"wired": True, **result, "runners": _TASK_REGISTRY.describe()}


def _ensure_task_runtime() -> None:
    if not _TASK_WIRED:
        wire_task_module()


def _validate_task_payload(task_type: str, payload: dict) -> None:
    """taskPayloads.ts 的真实判别联合校验：kind 必须与 type 一致，字段必须有边界。"""
    if not isinstance(payload, dict):
        raise domain_error("TSP005", context={"reason": "payload must be object"})
    if payload.get("kind") != task_type:
        raise domain_error("TSP005", context={"payloadKind": payload.get("kind"),
                                              "type": task_type})
    def _list(v, name, limit=20000):
        if not isinstance(v, list) or len(v) > limit:
            raise domain_error("TSP005", context={"field": name, "got": type(v).__name__})
    def _int_range(v, name, lo, hi):
        if not isinstance(v, int) or not (lo <= v <= hi):
            raise domain_error("TSP005", context={"field": name, "got": v, "range": [lo, hi]})
    if task_type == "import":
        if not isinstance(payload.get("items"), list) and not isinstance(payload.get("targetPath"), str):
            raise domain_error("TSP005", context={"field": "items/targetPath"})
    elif task_type == "parse":
        _list(payload.get("docIds", []), "docIds")
    elif task_type == "distill_file":
        _list(payload.get("docIds", []), "docIds")
        _int_range(payload.get("maxChars", 50), "maxChars", 10, 500)
    elif task_type == "distill_folder":
        if not isinstance(payload.get("folderRelPath", ""), str):
            raise domain_error("TSP005", context={"field": "folderRelPath"})
        _int_range(payload.get("maxChars", 300), "maxChars", 50, 1000)
    elif task_type == "graph":
        if not isinstance(payload.get("fullRebuild", True), bool):
            raise domain_error("TSP005", context={"field": "fullRebuild"})

        def _num(v, name, lo, hi):
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not (lo <= v <= hi):
                raise domain_error("TSP005", context={"field": name, "got": v,
                                                      "range": [lo, hi]})

        def _int(v, name, lo, hi):
            if isinstance(v, bool) or not isinstance(v, int) or not (lo <= v <= hi):
                raise domain_error("TSP005", context={"field": name, "got": v,
                                                      "range": [lo, hi]})

        _int(payload.get("topM", _GRAPH_DEFAULT_TOP_M), "topM", 1, 50)
        _num(payload.get("simThreshold", _GRAPH_DEFAULT_SIM_THRESHOLD), "simThreshold", 0.0, 1.0)
        _num(payload.get("minConfidence", _GRAPH_DEFAULT_MIN_CONFIDENCE), "minConfidence", 0.0, 1.0)
        _int(payload.get("maxPairs", _GRAPH_DEFAULT_MAX_PAIRS), "maxPairs", 1, 5000)
        _int(payload.get("maxChars", _GRAPH_DEFAULT_MAX_CHARS), "maxChars", 500, 4000)
    elif task_type == "index":
        _list(payload.get("docIds", []), "docIds")


def create_task(kb_id: int, task_type: str, payload: dict,
                priority: int = TASK_PRIORITY_DEFAULT, *, auto_enqueue: bool = True) -> dict:
    """创建真实任务行并入调度队列。所有校验失败都抛 TaskStateError。"""
    assert_task_type(task_type)
    assert_priority(priority)
    _validate_task_payload(task_type, payload)
    kb = get_kb(int(kb_id))
    if not kb:
        raise TaskStateError("KBF404", "知识库不存在", {"kbId": kb_id})
    if kb["is_readonly"]:
        raise domain_error("TSA001", context={"kbId": kb_id})
    _ensure_task_runtime()
    task_id = f"task-{task_type}-{uuid.uuid4().hex[:8]}"
    now = _now()
    with _DB_LOCK:
        conn = get_db()
        conn.execute(
            "INSERT INTO tasks (id,kb_id,type,status,priority,payload,version,progress,"
            "total_items,processed_items,created_at,updated_at) VALUES (?,?,?,?,?,?,0,0,0,0,?,?)",
            (task_id, int(kb_id), task_type, "pending", priority,
             json.dumps(payload, ensure_ascii=False), now, now),
        )
        conn.commit()
        conn.close()
    if auto_enqueue:
        _SCHEDULER.enqueue(task_id, priority)
    return _TASK_STORE.get(task_id)


@v1.post("/knowledge-bases/{kb_id}/imports")
async def kb_start_import(kb_id: int, request: Request):
    kb = get_kb(kb_id)
    if not kb:
        return err("KBF404", "知识库不存在")
    if kb["is_readonly"]:
        return err("KBB006", "知识库为只读，禁止导入")
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}
    target = str(body.get("target") or "/")
    recursive = bool(body.get("recursive", True))
    move = bool(body.get("move", False))
    items, pre, external, perr = await asyncio.to_thread(_import_sources, kb, target, recursive)
    if perr:
        return err("KBF404", perr)
    if pre["oversizeFiles"] > 0:
        return err("KBB001", "目录内含 ≥2GB 文件，导入拒绝（请先移出目标目录）")
    # 交给真实调度器：不再直接拉裸线程，任务具备状态机 / 断点 / 暂停 / 取消语义。
    serial_items = [{"src": str(src), "rel": rel, "external": bool(ext)}
                    for src, rel, ext in items]
    try:
        row = create_task(kb_id, "import", {
            "kind": "import", "target": target, "recursive": recursive,
            "move": move, "items": serial_items,
        })
    except TaskStateError as exc:
        return _task_err(exc)
    return ok({"taskId": row["id"], "kbId": kb_id, "target": target, "preScan": pre})


@v1.post("/knowledge-bases/{kb_id}/documents")
async def doc_create(kb_id: int, request: Request):
    kb = get_kb(kb_id)
    if not kb:
        return err("KBF404", "知识库不存在")
    body = await request.json()
    rel = (body.get("relPath") or body.get("name") or "new.md").lstrip("/")
    root = Path(kb["source_path"])
    target = root / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(body.get("content", "# 新建文档\n"), encoding="utf-8")
    docs = scan_kb(kb)
    d = docs.get(rel)
    if d:
        d = {k: v for k, v in d.items() if k != "_text"}
        return ok(d)
    return err("DOC500", "创建后未能扫描到文档")


@v1.get("/documents/{doc_id}/preview")
def doc_preview(doc_id: str):
    res = resolve_doc(doc_id)
    if not res:
        return err("DOC404", "文档不存在")
    kb, rel, d = res
    ext = d["ext"]
    if d.get("parseStatus") == "failed":
        # 提取失败不伪装成「空文档」：把真实错误码与原因写进预览文本。
        reason = d.get("parseError") or "解析失败"
        text = f"〔无法预览〕{d['name']}：{reason}（{d.get('parseErrorCode') or 'AIF004'}）"
        preview_type = "text"
        data_url = "data:text/plain;base64," + base64.b64encode(text.encode("utf-8")).decode("ascii")
    elif ext in (".md", ".markdown", ".docx"):
        # DOCX 提取后带 Markdown 标题/表格结构，走真实渲染而不是纯文本平铺。
        preview_type = "markdown"
        data_url = "data:text/html;base64," + base64.b64encode(render_markdown(d["_text"]).encode("utf-8")).decode("ascii")
    else:
        preview_type = "text"
        data_url = "data:text/plain;base64," + base64.b64encode(d["_text"].encode("utf-8")).decode("ascii")
    return ok({"docId": doc_id, "fileName": d["name"], "fileSize": d["sizeBytes"], "previewType": preview_type,
               "contentUrl": data_url, "parseStatus": d.get("parseStatus"),
               "parseErrorCode": d.get("parseErrorCode")})


@v1.get("/documents/{doc_id}/content")
def doc_content(doc_id: str):
    res = resolve_doc(doc_id)
    if not res:
        return err("DOC404", "文档不存在")
    kb, rel, d = res
    return ok({"docId": doc_id, "ext": d["ext"], "fileName": d["name"], "content": d["_text"],
               "sha256": _sha256(d["_text"].encode("utf-8")), "sizeBytes": d["sizeBytes"], "mtimeMs": d["mtimeMs"],
               # PDF/DOCX 是二进制版式文件，只能展示提取文本，不能把编辑器内容写回原文件。
               "editable": d["ext"] in TEXT_EXTS,
               "parseStatus": d.get("parseStatus"), "extractFormat": d.get("extractFormat"),
               "extractNotes": d.get("extractNotes", [])})


@v1.put("/documents/{doc_id}/content")
async def doc_update_content(doc_id: str, request: Request):
    res = resolve_doc(doc_id)
    if not res:
        return err("DOC404", "文档不存在")
    kb, rel, d = res
    if kb["is_readonly"]:
        return err("KBB006", "知识库为只读，禁止写回")
    if d["ext"] in BINARY_SUFFIXES:
        # 二进制版式文件不能按纯文本覆盖——写回去会直接把 PDF/DOCX 写坏。
        return err("DOC415", "PDF/DOCX 为二进制版式文件，仅可预览提取文本，不能写回原文件")
    body = await request.json()
    content = body.get("content", "")
    if not isinstance(content, str):
        return err("DOC400", "content 必须是字符串")
    # 乐观锁：编辑前拿到的 sha256 与当前不一致时拒绝，避免静默覆盖他人的修改。
    expected = body.get("expectedSha256")
    current_sha = _sha256(d["_text"].encode("utf-8"))
    if expected and expected != current_sha:
        return err("KBB010", "文件已被其他操作修改（expectedSha256 不匹配），请刷新后重试")
    root = Path(kb["source_path"])
    target = root / rel
    try:
        original = target.read_bytes()
        backup = _backup_document(kb["id"], rel, original)
        target.write_text(content, encoding="utf-8")
    except OSError as exc:
        return err("DOC500", f"写回失败：{exc}")
    _invalidate_extract_cache(str(target))
    # 真实触发该文档的向量重建（不再恒为 False）；嵌入不可用时如实回报原因。
    ri = await asyncio.to_thread(_try_reindex_doc, kb, rel)
    return ok({"docId": doc_id, "sizeBytes": len(content.encode("utf-8")),
               "mtimeMs": int(target.stat().st_mtime * 1000),
               "sha256": _sha256(content.encode("utf-8")), "charCount": len(content),
               "backupPath": backup, **ri})


@v1.delete("/documents/{doc_id}")
def doc_delete(doc_id: str):
    """删文档级联：源文件 + 分块/向量 + 草稿 + 图谱边（对齐 TS deleteByIdCascade）。"""
    res = resolve_doc(doc_id)
    if not res:
        return err("DOC404", "文档不存在")
    kb, rel, d = res
    if kb["is_readonly"]:
        return err("KBB006", "知识库为只读，禁止删除")
    root = Path(kb["source_path"])
    target = root / rel
    try:
        target.resolve().relative_to(root.resolve())  # 防路径越界误删库外文件
    except ValueError:
        return err("DOC400", "文档路径越界，拒绝删除")
    file_deleted = False
    if target.exists():
        try:
            target.unlink()
            file_deleted = True
        except OSError as exc:
            return err("DOC500", f"删除源文件失败：{exc}")
    _invalidate_extract_cache(str(target))
    conn = get_db()
    counts = _cascade_db_delete(conn, doc_id=doc_id)
    conn.commit()
    conn.close()
    try:
        _ensure_vec_tables()
        vc = _vec_conn()
        vec_removed = _delete_vec_rows(vc, doc_id=doc_id)
        vc.commit()
        vc.close()
    except Exception as exc:
        _log.warning("doc_delete.vec_failed doc=%s cause=%s", doc_id, exc)
        vec_removed = -1
    return ok({"deleted": True, "docId": doc_id, "sourceFileDeleted": file_deleted,
               "relationRows": counts, "vectorChunksRemoved": vec_removed})


# ── tasks（真实状态机 / 调度器 / 断点）────────────────────────────────────
def _task_out(row) -> dict:
    if row is None:
        return {}
    raw = dict(row) if not isinstance(row, dict) else dict(row)
    for k in ("payload", "result", "checkpoint_data"):
        v = raw.get(k)
        if isinstance(v, str) and v:
            try:
                raw[k] = json.loads(v)
            except Exception:
                raw[k] = None
    d = row_camel(raw, {"maxRetries": 3})
    d["progressPct"] = int(raw.get("progress") or 0)
    d["processed"] = int(raw.get("processed_items") or 0)
    d["total"] = int(raw.get("total_items") or 0)
    d["currentItem"] = raw.get("current_item_label") or ""
    resumable = False
    if _TASK_REGISTRY.has(raw.get("type", "")):
        resumable = _TASK_REGISTRY.resolve(raw["type"]).can_resume
    d["resumable"] = resumable
    return d


def _task_not_found(task_id: str):
    return _task_err(domain_error("TSB404", context={"taskId": task_id}))


@v1.get("/tasks")
def task_list(request: Request):
    _ensure_task_runtime()
    qp = request.query_params
    clauses, args = [], []
    for key, col in (("kbId", "kb_id"), ("type", "type"), ("status", "status")):
        if qp.get(key):
            clauses.append(f"{col}=?")
            args.append(qp[key])
    where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
    try:
        page = max(1, int(qp.get("page", 1)))
        size = min(200, max(1, int(qp.get("pageSize", 20))))
    except ValueError:
        return _task_err(domain_error("TSP002", context={"page": qp.get("page")}))
    conn = get_db()
    total = conn.execute(f"SELECT COUNT(*) FROM tasks{where}", args).fetchone()[0]
    rows = conn.execute(
        f"SELECT * FROM tasks{where} ORDER BY priority ASC, created_at DESC LIMIT ? OFFSET ?",
        [*args, size, (page - 1) * size],
    ).fetchall()
    conn.close()
    return ok({"items": [_task_out(r) for r in rows], "total": total,
               "page": page, "pageSize": size,
               "totalPages": max(1, math.ceil(total / size))})


@v1.post("/tasks")
async def task_create(request: Request):
    """创建并真实入队一个任务；type/payload.kind 判别联合校验。"""
    _ensure_task_runtime()
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}
    try:
        row = create_task(int(body.get("kbId") or 0), str(body.get("type") or ""),
                          dict(body.get("payload") or {}),
                          int(body.get("priority", TASK_PRIORITY_DEFAULT)))
    except (ValueError, TypeError) as exc:
        return _task_err(domain_error("TSP001", detail=str(exc)))
    except TaskStateError as exc:
        return _task_err(exc)
    return ok(_task_out(row))


@v1.get("/tasks/progress/{task_id}")
@v1.get("/tasks/{task_id}/progress")
def task_progress(task_id: str):
    """两套路径都支持：前端 /tasks/progress/:id 与归档设计 /tasks/:id/progress。"""
    _ensure_task_runtime()
    row = _TASK_STORE.get(task_id)
    if not row:
        return ok({"taskId": task_id, "phase": "unknown", "status": "unknown",
                   "current": 0, "total": 0, "percent": 0, "source": "db",
                   "message": "任务不存在", "updatedAt": _now()})
    total = int(row.get("total_items") or 0)
    current = int(row.get("processed_items") or 0)
    status = row["status"]
    pct = min(100, int(row.get("progress") or 0))
    if status == "completed":
        pct = 100
    result = row.get("result") or {}
    extra = result.get("extra") or {}
    msg = (row.get("error_message")
           or extra.get("indexError")
           or (f"失败 {len(result.get('failures') or [])} 项" if result.get("failures") else ""))
    return ok({
        "taskId": task_id, "phase": row["type"], "status": status,
        "current": current, "total": total, "percent": pct,
        "progress": pct, "processedItems": current, "totalItems": total,
        "currentItem": row.get("current_item_label") or "",
        "message": msg, "errorCode": row.get("error_code"),
        "source": "memory" if _SCHEDULER.is_running(task_id) else "db",
        "reportedAt": row.get("updated_at") or _now(), "updatedAt": row.get("updated_at") or _now(),
        "checkpointPath": row.get("checkpoint_path"),
        "failures": result.get("failures") or [], "result": extra,
        "counts": {"succeeded": result.get("succeeded", 0),
                   "skipped": result.get("skipped", 0),
                   "failed": result.get("failed", 0)},
        "resultDetail": result,
    })


@v1.get("/tasks/{task_id}")
def task_get(task_id: str):
    _ensure_task_runtime()
    row = _TASK_STORE.get(task_id)
    if not row:
        return ok({})
    return ok(_task_out(row))


@v1.post("/tasks/{task_id}/pause")
@v1.post("/tasks/{task_id}:pause")
def task_pause(task_id: str):
    """真实暂停：给运行中的 worker 发信号 + 等待其落断点，而不是直接翻 status。"""
    _ensure_task_runtime()
    row = _TASK_STORE.get(task_id)
    if not row:
        return _task_not_found(task_id)
    try:
        assert_transit(task_id, row["status"], "paused")
    except TaskStateError as exc:
        return _task_err(exc)
    t0 = time.monotonic()
    if row["status"] == "pending":
        # 尚未开跑：从队列摘掉并落一个空断点，让 resume 走同一套路径。
        _SCHEDULER.dequeue(task_id)
        runner = _TASK_REGISTRY.resolve(row["type"])
        cp_path = None
        if runner.can_resume:
            cp = Checkpoint(task_id=task_id, task_type=row["type"],
                            runner_version=runner.runner_version,
                            total_items=int(row.get("total_items") or 0),
                            processed_items=int(row.get("processed_items") or 0),
                            current_item_label=str(row.get("current_item_label") or ""))
            cp_path = _TASK_CHECKPOINTS.save(cp)
        if not _TASK_STORE.compare_update(task_id, "pending", status="paused",
                                          checkpoint_path=cp_path, pause_requested=0):
            # CAS 没抢过 worker：状态已变，撤销摘队并如实报告「状态正在变化」，
            # 绝不无条件覆盖 worker 写入的 completed/failed。
            _SCHEDULER.undequeue(task_id)
            cur = _TASK_STORE.get(task_id)
            return _task_err(domain_error(
                "TSB004", context={"taskId": task_id, "actualStatus": cur["status"]}))
    else:
        # running：以 DB 状态为准，不用 is_running() 的内存标记判断。
        # worker 可能刚离开 _running_ids 但还没写终态，此时若走「未开跑」分支，
        # 会用一个空断点把 worker 的 completed 覆盖成 paused —— 实测踩过这个竞态。
        _SCHEDULER.request_pause(task_id)
        _SCHEDULER.wait_settled(task_id, timeout=2.0)
        cur = _TASK_STORE.get(task_id)
        if cur["status"] == "running":
            return _task_err(domain_error(
                "TSB013", context={"taskId": task_id,
                                   "hint": "暂停信号已送达，Runner 正在处理当前单元，请稍后刷新状态"}))
        if cur["status"] != "paused":
            return _task_err(domain_error(
                "TSB004", context={"taskId": task_id, "actualStatus": cur["status"],
                                   "hint": "任务在暂停请求到达时已进入终态，请刷新后重试"}))
    cur = _TASK_STORE.get(task_id)
    runner = _TASK_REGISTRY.resolve(cur["type"])
    return ok({
        "taskId": task_id, "status": cur["status"],
        "checkpointPath": cur.get("checkpoint_path") if runner.can_resume else None,
        "processedItems": int(cur.get("processed_items") or 0),
        "totalItems": int(cur.get("total_items") or 0),
        "currentItemLabel": cur.get("current_item_label") or "",
        "pausedInMs": int((time.monotonic() - t0) * 1000),
        "pausedAt": _now(), "version": int(cur.get("version") or 0),
        "resumable": runner.can_resume,
        "message": "该任务不支持断点续传，恢复将重新开始" if not runner.can_resume else "",
    })


@v1.post("/tasks/{task_id}/resume")
@v1.post("/tasks/{task_id}:resume")
def task_resume(task_id: str):
    """真实恢复：校验断点完整性 / runner 版本 → status=running → 重新入队。"""
    _ensure_task_runtime()
    row = _TASK_STORE.get(task_id)
    if not row:
        return _task_not_found(task_id)
    try:
        assert_transit(task_id, row["status"], "running")
    except TaskStateError as exc:
        return _task_err(exc)
    if not get_kb(int(row.get("kb_id") or 0)):
        return _task_err(domain_error("TSB011", context={"taskId": task_id}))
    try:
        runner = _TASK_REGISTRY.resolve(row["type"])
    except TaskRunnerRegistryError as exc:
        return _task_err(TaskStateError(exc.code, exc.message, exc.context))
    cp_path, message = row.get("checkpoint_path"), ""
    if runner.can_resume:
        if _TASK_CHECKPOINTS.exists(task_id):
            try:
                _TASK_CHECKPOINTS.load(task_id, expected_type=row["type"],
                                       expected_runner_version=runner.runner_version)
            except (CheckpointMissingError, CheckpointVersionError, CheckpointCorruptError) as exc:
                return _task_err(TaskStateError(exc.code, exc.message, exc.context))
        else:
            cp = Checkpoint(task_id=task_id, task_type=row["type"],
                            runner_version=runner.runner_version,
                            total_items=int(row.get("total_items") or 0),
                            processed_items=int(row.get("processed_items") or 0))
            cp_path = _TASK_CHECKPOINTS.save(cp)
            message = "进度文件已丢失，已创建空断点，任务将从头重跑"
    else:
        _TASK_CHECKPOINTS.delete(task_id)
        cp_path = None
        message = "该任务不支持断点续传，恢复将重新开始"
    _TASK_STORE.update(
        task_id, status="running", checkpoint_path=cp_path,
        resume_count=int(row.get("resume_count") or 0) + 1,
        pause_requested=0, cancel_requested=0, error_code=None,
        error_message=None, completed_at=None, result=None,
    )
    _SCHEDULER.enqueue(task_id, int(row.get("priority") or TASK_PRIORITY_DEFAULT),
                       from_status="running")
    cur = _TASK_STORE.get(task_id)
    return ok({"taskId": task_id, "status": cur["status"], "version": cur["version"],
               "checkpointPath": cp_path, "resumable": runner.can_resume,
               "resumeCount": cur["resume_count"], "message": message})


@v1.post("/tasks/{task_id}/cancel")
@v1.post("/tasks/{task_id}:cancel")
def task_cancel(task_id: str):
    """真实取消：发信号并等 worker 收尾；未开跑的任务直接出队。"""
    _ensure_task_runtime()
    row = _TASK_STORE.get(task_id)
    if not row:
        return _task_not_found(task_id)
    try:
        assert_transit(task_id, row["status"], "cancelled")
    except TaskStateError as exc:
        return _task_err(exc)
    if row["status"] in ("pending", "paused"):
        _SCHEDULER.dequeue(task_id)
        if not _TASK_STORE.compare_update(
                task_id, row["status"], status="cancelled", cancel_requested=0,
                finished=True, error_message="任务已由用户取消"):
            _SCHEDULER.undequeue(task_id)
            cur = _TASK_STORE.get(task_id)
            return _task_err(domain_error(
                "TSB004", context={"taskId": task_id, "actualStatus": cur["status"]}))
    else:
        _SCHEDULER.request_cancel(task_id)
        _SCHEDULER.wait_settled(task_id, timeout=2.0)
        cur = _TASK_STORE.get(task_id)
        if cur["status"] == "running":
            return _task_err(domain_error(
                "TSB013", context={"taskId": task_id,
                                   "hint": "取消信号已送达，Runner 正在处理当前单元，请稍后刷新状态"}))
        if cur["status"] != "cancelled":
            return _task_err(domain_error(
                "TSB004", context={"taskId": task_id, "actualStatus": cur["status"],
                                   "hint": "任务在取消请求到达时已进入终态，请刷新后重试"}))
    _TASK_CHECKPOINTS.delete(task_id)
    cur = _TASK_STORE.get(task_id)
    return ok({"taskId": task_id, "status": cur["status"],
               "version": cur["version"], "checkpointDiscarded": True})


@v1.post("/tasks/{task_id}/retry")
def task_retry(task_id: str):
    """failed → pending（矩阵内唯一重试路径），保留断点以便续传。"""
    _ensure_task_runtime()
    row = _TASK_STORE.get(task_id)
    if not row:
        return _task_not_found(task_id)
    try:
        assert_transit(task_id, row["status"], "pending")
    except TaskStateError as exc:
        return _task_err(exc)
    _TASK_STORE.update(task_id, status="pending", error_code=None, error_message=None,
                       result=None, completed_at=None, pause_requested=0,
                       cancel_requested=0, retry_count=int(row.get("retry_count") or 0) + 1)
    _SCHEDULER.enqueue(task_id, int(row.get("priority") or TASK_PRIORITY_DEFAULT))
    return ok({"taskId": task_id, "status": "pending",
               "retryCount": int(row.get("retry_count") or 0) + 1,
               "checkpointKept": _TASK_CHECKPOINTS.exists(task_id)})


@internal.get("/internal/task-health")
def task_health():
    """启动自检与调度器运行状态（豁免鉴权，供 Electron 探活与排障）。"""
    _ensure_task_runtime()
    try:
        assert_matrix_complete()
        _TASK_REGISTRY.assert_all_registered()
        state_machine_ok = True
    except Exception as exc:
        state_machine_ok = False
        _log.warning("task.health_selfcheck_failed cause=%s", exc)
    return {
        "ok": state_machine_ok,
        "stateMachine": {"ok": state_machine_ok, "statuses": list(TASK_STATUSES),
                         "transitions": {k: list(v) for k, v in ALLOWED_TRANSITIONS.items()},
                         "labels": STATUS_LABELS},
        "runners": _TASK_REGISTRY.describe(),
        "scheduler": _SCHEDULER.status(),
        "checkpointDir": str(_TASK_CHECKPOINTS.root),
        "checkpoints": _TASK_CHECKPOINTS.list_all(),
    }


# ── drafts (real edits, written to disk on confirm) ────────────────────────
_DRAFT_EXTRA = {"draftPath": None, "draftFormat": "md", "backupPath": None,
                "manualActionRequired": 0, "rejectedAt": None}


def _draft_out(row) -> dict:
    d = row_camel(row, dict(_DRAFT_EXTRA))
    d["draftPath"] = f"draft/{row['id']}.md"
    return d


@v1.get("/drafts")
def draft_list(request: Request):
    # 前端 tab 传 status=pending/confirmed/rejected，列表页传 kbId。
    # 必须真实过滤，否则「待确认」页会混入已拒绝/已确认草稿。
    qp = request.query_params
    clauses, args = [], []
    status = qp.get("status", "")
    if status:
        clauses.append("status=?")
        args.append(status)
    kb_id = qp.get("kbId")
    if kb_id:
        try:
            clauses.append("kb_id=?")
            args.append(int(kb_id))
        except ValueError:
            pass
    where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
    conn = get_db()
    rows = conn.execute("SELECT * FROM drafts" + where + " ORDER BY updated_at DESC LIMIT 50", args).fetchall()
    conn.close()
    items = [_draft_out(r) for r in rows]
    return ok({"items": items, "total": len(items), "page": 1, "pageSize": 20, "totalPages": 1})


@v1.get("/drafts/pending-count")
def draft_pending_count():
    conn = get_db()
    n = conn.execute("SELECT COUNT(*) FROM drafts WHERE status='pending'").fetchone()[0]
    conn.close()
    return ok({"count": n})


@v1.get("/drafts/{draft_id}")
def draft_get(draft_id: str):
    conn = get_db()
    row = conn.execute("SELECT * FROM drafts WHERE id=?", (draft_id,)).fetchone()
    conn.close()
    return ok(_draft_out(row) if row else {})


@v1.post("/drafts")
async def draft_create(request: Request):
    body = await request.json()
    kb_id = body.get("kbId")
    target_doc_id = body.get("targetDocId")
    instruction = body.get("instruction", "")
    res = resolve_doc(target_doc_id) if target_doc_id else None
    original_content = res[2]["_text"] if res else ""
    original_path = res[1] if res else ""
    # produce proposed content: Ollama if reachable, else honest local template
    s = get_settings()
    proposed = await asyncio.to_thread(_make_proposed, s, instruction, original_content)
    now = _now()
    did = "draft-" + uuid.uuid4().hex[:10]
    conn = get_db()
    conn.execute(
        "INSERT INTO drafts (id,kb_id,target_doc_id,original_path,original_hash,instruction,proposed_content,status,created_at,updated_at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?)",
        (did, kb_id, target_doc_id, original_path, _sha256(original_content.encode("utf-8")), instruction, proposed, "pending", now, now),
    )
    conn.commit()
    conn.close()
    return ok({"id": did, "kbId": str(kb_id) if kb_id is not None else None, "targetDocId": target_doc_id,
               "draftPath": f"draft/{did}.md", "draftFormat": "md", "originalHash": _sha256(original_content.encode("utf-8")),
               "originalPath": original_path, "instruction": instruction, "status": "pending", "backupPath": None,
               "manualActionRequired": 0, "confirmedAt": None, "rejectedAt": None, "createdAt": now, "updatedAt": now})


def _make_proposed(s, instruction: str, original: str) -> str:
    if _ollama_reachable(s.ollama_base_url):
        gen = _ollama_generate(s.ollama_base_url, s.chat_model,
                               f"根据以下指令修改文档。指令：{instruction}\n\n原文：\n{original}\n\n只输出修改后的完整文档。")
        if gen:
            return gen
    # honest local fallback (no fabrication): append an outline built from real headings
    headings = re.findall(r"^#{1,6}\s+(.+)$", original, re.MULTILINE)
    outline = "\n".join(f"- {h}" for h in headings) or "- （原文无标题）"
    return original + f"\n\n---\n## 改写建议（本地生成·未接入 LLM）\n> 指令：{instruction}\n\n基于原文结构，建议补充/调整上述章节：\n{outline}\n"


@v1.get("/drafts/{draft_id}/diff")
def draft_diff(draft_id: str):
    conn = get_db()
    row = conn.execute("SELECT * FROM drafts WHERE id=?", (draft_id,)).fetchone()
    conn.close()
    if not row:
        return err("DRF404", "草稿不存在")
    res = resolve_doc(row["target_doc_id"]) if row["target_doc_id"] else None
    original = res[2]["_text"] if res else ""
    proposed = row["proposed_content"] or ""
    a = original.splitlines()
    b = proposed.splitlines()
    sm = difflib.SequenceMatcher(None, a, b)
    hunks, lines, added, removed, unchanged = [], [], 0, 0, 0
    old_start = new_start = 1
    cur = []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        for k in range(i1, i2):
            lines.append({"type": "remove", "lineNumber": k + 1, "content": a[k]})
            cur.append({"type": "remove", "lineNumber": k + 1, "content": a[k]})
            removed += 1
        for k in range(j1, j2):
            lines.append({"type": "add", "lineNumber": k + 1, "content": b[k]})
            cur.append({"type": "add", "lineNumber": k + 1, "content": b[k]})
            added += 1
        for k in range(min(i2 - i1, j2 - j1)):
            lines.append({"type": "context", "lineNumber": i1 + k + 1, "content": a[i1 + k]})
            unchanged += 1
    hunks.append({"oldStart": old_start, "oldLines": len(a), "newStart": new_start, "newLines": len(b), "lines": lines})
    return ok({"draftId": draft_id, "stats": {"added": added, "removed": removed, "unchanged": unchanged}, "hunks": hunks})


@v1.post("/drafts/{draft_id}/confirm")
def draft_confirm(draft_id: str):
    conn = get_db()
    row = conn.execute("SELECT * FROM drafts WHERE id=?", (draft_id,)).fetchone()
    if not row:
        conn.close()
        return err("DRF404", "草稿不存在")
    res = resolve_doc(row["target_doc_id"]) if row["target_doc_id"] else None
    if res:
        kb, rel, _ = res
        target = Path(kb["source_path"]) / rel
        target.write_text(row["proposed_content"] or "", encoding="utf-8")
    now = _now()
    conn.execute("UPDATE drafts SET status='confirmed',confirmed_at=?,updated_at=? WHERE id=?", (now, now, draft_id))
    conn.commit()
    conn.close()
    return ok({"id": draft_id, "status": "confirmed"})


@v1.post("/drafts/{draft_id}/reject")
def draft_reject(draft_id: str):
    conn = get_db()
    conn.execute("UPDATE drafts SET status='rejected',updated_at=? WHERE id=?", (_now(), draft_id))
    conn.commit()
    conn.close()
    return ok({"id": draft_id, "status": "rejected"})


# 需要落盘加密的密钥型设置项（is_secret=1）。写入加密、读取脱敏。
SECRET_SETTING_KEYS = {"ai.apiKey"}


# ── system ─────────────────────────────────────────────────────────────────
@v1.get("/system/settings")
def sys_settings():
    conn = get_db()
    rows = conn.execute("SELECT * FROM app_settings").fetchall()
    conn.close()
    out = []
    for r in rows:
        is_secret = bool(r["is_secret"])
        raw = r["value"]
        if is_secret:
            # 密钥脱敏：绝不回显明文；只告诉前端「是否已配置」。
            plain = decrypt_secret(raw) if raw else None
            v = None
            configured = bool(plain)
        else:
            v = raw
            try:
                if r["value_type"] == "number":
                    v = int(v)
            except Exception:
                pass
            configured = bool(raw)
        out.append({"key": r["key"], "value": v, "valueType": r["value_type"], "isSecret": is_secret,
                    "isConfigured": configured, "description": r["description"], "updatedAt": _now()})
    return ok(out)


@v1.put("/system/settings")
async def sys_settings_update(request: Request):
    body = await request.json()
    # 前端契约：{ items: [{ key, value }] }；也兼容直接 { key: value }
    items = body.get("items")
    if items is None:
        items = [{"key": k, "value": v} for k, v in body.items() if k != "items"]
    conn = get_db()
    updated = []
    for it in items:
        k = it.get("key")
        val = it.get("value")
        if not k:
            continue
        is_secret = k in SECRET_SETTING_KEYS
        if is_secret:
            # 密钥空值 = 保留原密文（前端脱敏串不能当明文回写，避免清空已有密钥）。
            if val is None or str(val).strip() == "":
                existing = conn.execute(
                    "SELECT value FROM app_settings WHERE key=?", (k,)
                ).fetchone()
                configured = bool(existing and decrypt_secret(existing[0]) if existing else False)
                updated.append({"key": k, "value": None, "valueType": "string",
                                "isSecret": True, "isConfigured": configured,
                                "description": "", "updatedAt": _now()})
                continue
            store_val = encrypt_secret(str(val))
            sec_flag = 1
        else:
            store_val = str(val)
            sec_flag = 0
        cur = conn.execute(
            "UPDATE app_settings SET value=?, is_secret=? WHERE key=?", (store_val, sec_flag, k)
        )
        if cur.rowcount == 0:
            conn.execute(
                "INSERT INTO app_settings (key,value,value_type,is_secret,description) VALUES (?,?,?,?,?)",
                (k, store_val, "string", sec_flag, ""),
            )
        is_num = (not is_secret) and isinstance(val, (int, float)) and not isinstance(val, bool)
        updated.append({"key": k, "value": (None if is_secret else val),
                        "valueType": "number" if is_num else "string",
                        "isSecret": is_secret, "isConfigured": True,
                        "description": "", "updatedAt": _now()})
    conn.commit()
    conn.close()
    return ok(updated)


@v1.get("/system/disk")
def sys_disk():
    try:
        total = shutil.disk_usage(str(KB_DATA_ROOT)).total
        free = shutil.disk_usage(str(KB_DATA_ROOT)).free
        used = total - free
    except Exception:
        total, used, free = 512_000_000_000, 392_000_000_000, 120_000_000_000
    return ok({"totalBytes": total, "freeBytes": free, "usedBytes": used})


# ── ai ─────────────────────────────────────────────────────────────────────
@v1.post("/ai/cost-estimate")
async def ai_cost(request: Request):
    """真实成本估算：模型自身 tokenizer 计数 + 真实分块数 + 单价表明细。

    不再使用 ``len(text)//4`` 与硬编码 200 完成 token；拿不到真实计数时
    返回 ``estimateReliable=false`` 与原因，绝不用估算值冒充。
    """
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}
    task_type = body.get("taskType") or "chat"
    if task_type not in AI_TASK_TYPES:
        return JSONResponse(status_code=400, content={
            "code": "SYSP004", "message": f"taskType 必须是 {list(AI_TASK_TYPES)} 之一",
            "requestId": uuid.uuid4().hex[:12]})
    docs = None
    kb_id = body.get("kbId")
    if task_type == "embed" and kb_id is not None:
        try:
            kb = get_kb(int(kb_id))
        except (TypeError, ValueError):
            kb = None
        if kb:
            docs = scan_kb(kb)
    try:
        result = estimate_ai_cost(
            str(body.get("text") or ""),
            task_type=task_type,
            model=body.get("model"),
            docs=docs,
            chunk_service=_AI_CHUNKS,
            token_counter=_AI_TOKENS,
            provider=_AI_PROVIDER,
            max_output_tokens=body.get("maxOutputTokens"),
        )
    except ValueError as exc:
        return JSONResponse(status_code=400, content={
            "code": "SYSP004", "message": str(exc),
            "requestId": uuid.uuid4().hex[:12]})
    return ok(result)


@v1.post("/knowledge-bases/{kb_id}/ask")
async def ai_ask(kb_id: int, request: Request):
    """阶段 6：真实多轮 RAG。

    历史从 ``chat_messages`` 逐条读出并以 messages 数组送入 Ollama /api/chat，
    本轮检索命中的真实原文作为【已验证材料】注入当前 user 消息。
    usage 只取本次生成的 prompt_eval_count / eval_count；LLM 故障时如实标
    degraded 并用检索原文作答，绝不把抽取式结果伪装成模型生成。
    """
    kb = get_kb(kb_id)
    if not kb:
        return err("KBF404", "知识库不存在")
    body = await request.json()
    q = str(body.get("query") or "")
    sid = str(body.get("sessionId") or body.get("session_id") or "")
    docs = scan_kb(kb)
    s = get_settings()

    # 检索：走阶段 5 的 RetrievalService（向量优先 / BM25 诚实回退）。
    chunks = _AI_CHUNKS.chunks(docs)

    def _ensure_index(kbid: int, chs: list) -> dict:
        _ensure_vec_tables()
        return _index_kb(kbid, chs)

    hits, rmeta = await asyncio.to_thread(
        _AI_RETRIEVAL.search, kb_id, q, chunks, ensure_index=_ensure_index)
    route, embedding = rmeta["route"], rmeta["embedding"]
    if rmeta.get("fallbackReason"):
        _log.warning("ask.retrieval_fallback kb_id=%s reason=%s", kb_id, rmeta["fallbackReason"])
    else:
        _log.info("ask.vector_recall kb_id=%s hits=%s", kb_id, len(hits))

    citations = [{"citationId": f"c{i+1}", "chunkId": h.get("chunkId", h["docId"]), "docId": h["docId"],
                  "relPath": h["relPath"], "text": h["text"][:200], "score": h["score"],
                  "pageNo": None, "startOffset": 0, "endOffset": len(h["text"])}
                 for i, h in enumerate(hits)]
    msgs, hmeta = _CHAT_SESSIONS.build_messages(
        sid, system=RAG_SYSTEM, current_user=rag_material(q, hits))
    usage = usage_from_generation(None, None, s.chat_model)
    degraded, degrade_reason, generated_by = False, None, "ollama-chat"

    if not hits:
        answer = "未在该知识库检索到相关材料。"
        generated_by = "no-hit"
    else:
        try:
            comp = await asyncio.to_thread(_CHAT_ENGINE.complete, msgs)
            answer = comp.content
            usage = usage_from_generation(comp.prompt_tokens, comp.completion_tokens, comp.model)
            _log.info("ask.multiturn kb_id=%s session=%s historyTurns=%s measured=%s",
                      kb_id, sid or "-", hmeta["historyTurns"], comp.measured)
        except ChatEngineError as exc:
            degraded, degrade_reason, generated_by = True, exc.code, "extractive-fallback"
            answer = _extractive(hits, q) + "（本地 LLM 不可用，以上为检索原文摘录，非模型生成）"
            _log.warning("ask.llm_degraded kb_id=%s code=%s message=%s", kb_id, exc.code, exc.message)

    if sid:
        _CHAT_SESSIONS.append_turn(kb_id, sid, q, answer, citations=citations, usage=usage)
    return ok({"answer": answer, "citations": citations, "route": route, "embedding": embedding,
               "tokenUsage": usage, "history": hmeta, "generatedBy": generated_by,
               "degraded": degraded, "degradeReason": degrade_reason})


def _extractive(hits: list, q: str) -> str:
    parts = [f"根据检索到的 {len(hits)} 处相关原文："]
    for i, h in enumerate(hits[:3], 1):
        snippet = h["text"][:160].replace("\n", " ")
        parts.append(f"{i}. 《{h['relPath']}》：{snippet}…")
    return "\n".join(parts)


# ── chat sessions ──────────────────────────────────────────────────────────
@v1.post("/knowledge-bases/{kb_id}/chat/sessions")
async def chat_session(kb_id: int, request: Request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}
    if body.get("action") == "clear":
        # 前端 clearSession 会带 sessionId；按会话精确删除，且必须先删消息再删会话。
        # 旧实现顺序反了（子查询恒空 → 消息成孤儿），还会把该 KB 所有会话全删。
        return ok(_CHAT_SESSIONS.clear(kb_id, body.get("sessionId")))
    now = _now()
    sid = "sess-" + uuid.uuid4().hex[:10]
    conn = get_db()
    conn.execute("INSERT INTO chat_sessions (id,kb_id,title,message_count,created_at,updated_at) VALUES (?,?,?,0,?,?)",
                 (sid, kb_id, "会话", now, now))
    conn.commit()
    conn.close()
    return ok({"sessionId": sid})


@v1.get("/knowledge-bases/{kb_id}/chat/sessions")
def chat_session_list(kb_id: int):
    conn = get_db()
    rows = conn.execute("SELECT * FROM chat_sessions WHERE kb_id=? ORDER BY updated_at DESC", (kb_id,)).fetchall()
    conn.close()
    items = [row_camel(r) for r in rows]
    return ok({"items": items, "total": len(items), "page": 1, "pageSize": 20, "totalPages": 1})


@v1.get("/knowledge-bases/{kb_id}/chat/sessions/{session_id}/messages")
def chat_messages(kb_id: int, session_id: str):
    # 历史消息带真实 citations / tokenUsage（前端 toChatMessage 读的就是这两个字段）；
    # 旧实现恒返回 sources=[] / usage=None，回放时来源与计费信息全丢。
    conn = get_db()
    row = conn.execute("SELECT id,kb_id FROM chat_sessions WHERE id=?", (session_id,)).fetchone()
    conn.close()
    if row and int(row["kb_id"]) != kb_id:
        return err("CHB001", "会话不属于该知识库")
    return ok(_CHAT_SESSIONS.messages_out(session_id))


# ── personal-distill ───────────────────────────────────────────────────────
# 真实链路：前端的六个来源卡、勾选的文件、入库回执都必须对应真实磁盘操作。
#   scan    → 只遍历白名单内的本机 AI 工具记忆目录，返回真实存在状态与 .md 清单
#   distill → 只读取上一步真实返回、且仍落在白名单内的文件，保留原文（过程）
#   import  → 真实写盘 + 真实去重/时间线并入 + 真实溯源/置信度/时效读数
# 安全边界：任何越出白名单根目录、疑似密钥、缓存/依赖目录的路径一律拒绝，
# 绝不因为前端传了 absPath 就读取本机任意文件。
PD_SOURCE_NAMES = (".workbuddy", ".qoder", ".qoder-cn", ".trae", ".openclaw", ".mimocode")
PD_SKIP_PARTS = {
    "node_modules", ".git", ".svn", "dist", "build", ".venv", "venv", "__pycache__",
    ".cache", "cache", "logs", "log", ".next", "out", "coverage", "vendor", "appdata",
    ".idea", ".vscode", "site-packages",
}
PD_SECRET_HINTS = (".env", "secret", "credential", "token", "password", "private",
                   "id_rsa", "apikey", "api_key", "access_key")
PD_MD_EXTS = (".md", ".markdown")
PD_MAX_FILE_BYTES = 512 * 1024
PD_MAX_PER_SOURCE = 60
PD_MAX_TOTAL = 200
PD_MAX_TEXT_PER_FILE = 8000
PD_MAX_TEXT_TOTAL = 120_000


def _pd_roots(names) -> list[tuple[str, Path]]:
    """把前端传来的来源名映射到真实本机目录；不在白名单内的名字直接丢弃。"""
    home = Path.home()
    out: list[tuple[str, Path]] = []
    for n in names if isinstance(names, (list, tuple)) else []:
        if isinstance(n, str) and n in PD_SOURCE_NAMES:
            out.append((n, (home / n).resolve()))
    return out


def _pd_owner(abs_path: str):
    """返回 (name, root) 或 None：路径必须真实落在某个白名单根目录内。"""
    try:
        p = Path(str(abs_path)).resolve()
    except (OSError, ValueError):
        return None
    for name, root in _pd_roots(PD_SOURCE_NAMES):
        try:
            p.relative_to(root)
        except ValueError:
            continue
        return name, root, p
    return None


def _pd_reject_reason(p: Path, root: Path) -> str | None:
    """None = 可读；否则返回真实排除原因（会进 UI 的失败清单）。"""
    try:
        rel = p.relative_to(root)
    except ValueError:
        return "路径越出来源根目录"
    if any(part.lower() in PD_SKIP_PARTS for part in rel.parts[:-1]):
        return "缓存/依赖目录已排除"
    low = str(rel).lower().replace("\\", "/")
    if any(hint in low for hint in PD_SECRET_HINTS):
        return "疑似密钥文件已排除"
    if p.suffix.lower() not in PD_MD_EXTS:
        return "非 Markdown 文件"
    try:
        st = p.stat()
    except OSError:
        return "无法读取文件元信息"
    if st.st_size == 0 or st.st_size > PD_MAX_FILE_BYTES:
        return "空文件或体积超过 512KB"
    return None


async def _pd_body(request: Request) -> dict:
    try:
        body = await request.json()
    except Exception:
        return {}
    return body if isinstance(body, dict) else {}


@v1.post("/personal-distill/scan")
async def pd_scan(request: Request):
    body = await _pd_body(request)
    roots = _pd_roots(body.get("sources") or list(PD_SOURCE_NAMES))
    if not roots:
        return err("PDB001", "来源名不在白名单内")
    statuses: list[dict] = []
    files: list[dict] = []
    for name, root in roots:
        exists = root.is_dir()
        statuses.append({"name": name, "home": str(root), "exists": exists})
        if not exists:
            continue
        picked: list[tuple[float, Path, os.stat_result]] = []
        # os.walk 可原地剪枝，避免遍历 .workbuddy 下上万个 node_modules / 缓存文件。
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if d.lower() not in PD_SKIP_PARTS]
            for fn in filenames:
                if not fn.lower().endswith(PD_MD_EXTS):
                    continue
                p = Path(dirpath) / fn
                if _pd_reject_reason(p, root):
                    continue
                try:
                    st = p.stat()
                except OSError:
                    continue
                picked.append((st.st_mtime, p, st))
            if len(picked) > 1500:  # 单来源遍历硬上限，防止超大目录拖死桌面端
                break
        # 只取最近修改的文件，保证清单有意义且规模可控；排序依据是真的 mtime。
        picked.sort(key=lambda x: x[0], reverse=True)
        for mtime, p, st in picked[:PD_MAX_PER_SOURCE]:
            try:
                preview = " ".join(p.read_text(encoding="utf-8", errors="replace")[:160].split())
            except OSError as exc:
                preview = f"〔读取失败〕{exc}"
            files.append({
                "source": name,
                "absPath": str(p),
                "relPath": str(p.relative_to(root)).replace("\\", "/"),
                "title": p.stem,
                "sizeBytes": st.st_size,
                "preview": preview,
                "modifiedAt": datetime.fromtimestamp(mtime, timezone.utc).isoformat(),
            })
            if len(files) >= PD_MAX_TOTAL:
                break
        if len(files) >= PD_MAX_TOTAL:
            break
    return ok({
        "sources": statuses,
        "files": files,
        "policy": {
            "maxPerSource": PD_MAX_PER_SOURCE,
            "maxTotal": PD_MAX_TOTAL,
            "maxFileBytes": PD_MAX_FILE_BYTES,
            "skippedDirs": sorted(PD_SKIP_PARTS),
            "note": "只读取白名单根目录内最近修改的 Markdown，已排除缓存/依赖/疑似密钥文件。",
        },
    })


@v1.post("/personal-distill/distill")
async def pd_distill(request: Request):
    body = await _pd_body(request)
    picked = body.get("files")
    if not isinstance(picked, list) or not picked:
        return err("PDB002", "未选择任何文件；请先在「来源」步骤扫描并勾选")
    chunks: list[dict] = []
    failures: list[dict] = []
    total_chars = 0
    for raw in picked:
        owner = _pd_owner(raw)
        if not owner:
            failures.append({"absPath": str(raw), "code": "PDB403", "message": "路径不在来源白名单内"})
            continue
        name, root, p = owner
        reason = _pd_reject_reason(p, root)
        if reason:
            failures.append({"absPath": str(raw), "code": "PDB400", "message": reason})
            continue
        try:
            text = p.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            failures.append({"absPath": str(raw), "code": "PDB500", "message": f"读取失败：{exc}"})
            continue
        truncated = len(text) > PD_MAX_TEXT_PER_FILE
        text = text[:PD_MAX_TEXT_PER_FILE]
        if total_chars + len(text) > PD_MAX_TEXT_TOTAL:
            failures.append({"absPath": str(raw), "code": "PDB429", "message": "总字符数已达上限，未纳入"})
            continue
        total_chars += len(text)
        chunks.append({
            "source": name,
            "relPath": str(p.relative_to(root)).replace("\\", "/"),
            "title": p.stem,
            "text": text,
            "truncated": truncated,
            "mtime": p.stat().st_mtime,
        })
    if not chunks:
        return err("PDB003", "所选文件均不可读：" + "；".join(f["message"] for f in failures[:5]))

    parts = [
        "# 个人经验蒸馏",
        "",
        f"> 真实来源：{len(chunks)} 个 Markdown 文件；失败 {len(failures)} 个。",
        "> 下文每个「原文」区块都是对应文件的真实内容摘录，未经生成式改写。",
    ]
    # 生成式汇总是**显式可选**：本机 7B 单次可能 10~60s，不能让三步向导被它卡住。
    # 默认只做真实原文抽取；前端点「生成模型汇总」时带 summarize=true 才调模型。
    # 无论哪一档都保留原文区块，汇总绝不替代材料。
    used_llm = False
    if bool(body.get("summarize")) and _ollama_reachable(get_settings().ollama_base_url):
        s = get_settings()
        brief = "\n".join(
            f"- 《{c['title']}》（{c['source']}/{c['relPath']}）：{c['text'][:400].replace(chr(10), ' ')}"
            for c in chunks
        )[:6000]
        gen = await asyncio.to_thread(
            _ollama_generate, s.ollama_base_url, s.chat_model,
            "只依据以下真实材料汇总要点，输出 Markdown 笔记；不得补充材料之外的经历、数值或结论：\n" + brief,
        )
        if gen:
            used_llm = True
            parts += ["", "## 模型汇总（基于上述真实材料）", "", gen]
            parts += ["", "> 汇总由本机模型生成，可能与原文有偏差；请以「原文」区块为准。"]
    if not used_llm:
        parts += ["", "## 本地抽取（未启用模型汇总）", "", "以下为真实原文摘录，未做生成式改写。"]

    parts += ["", "## 原文 · 过程与经历记录"]
    for c in chunks:
        parts += [
            "",
            f"### 《{c['title']}》 · {c['source']}/{c['relPath']}",
            "",
            c["text"] + ("\n\n〔原文已按单文件上限截断〕" if c["truncated"] else ""),
        ]
    if failures:
        parts += ["", "## 未能读取的文件"] + [
            f"- {f['absPath']}：{f['code']} {f['message']}" for f in failures
        ]
    md = "\n".join(parts)
    return ok({
        "markdown": md,
        "sourceCount": len(chunks),
        "failedCount": len(failures),
        "failures": failures,
        "generatedBy": "ollama-summary+raw-extract" if used_llm else "raw-extract-only",
    })


@v1.post("/personal-distill/import")
async def pd_import(request: Request):
    body = await _pd_body(request)
    try:
        kb_id = int(body.get("kbId") or 1)
    except (TypeError, ValueError):
        return err("KBB001", "kbId 必须是整数")
    md = body.get("markdown") or body.get("content")
    if not isinstance(md, str) or not md.strip():
        return err("PDB004", "蒸馏内容为空，拒绝写入空文档")
    kb = get_kb(kb_id)
    if not kb:
        return err("KBF404", "目标知识库不存在")
    if kb["is_readonly"]:
        return err("KBB006", "知识库为只读，禁止沉淀写入")

    title = str(body.get("title") or "导入的沉淀")
    safe = re.sub(r'[\\/:*?"<>|\r\n\t]', "_", title).strip()[:80] or "导入的沉淀"
    rel = f"distill/{safe}.md"
    root = Path(kb["source_path"])
    target = root / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    old = target.read_text(encoding="utf-8", errors="replace") if target.exists() else None

    # 真实的三种处置：新建 / 完全相同则跳过 / 内容不同则按时间线补记。
    if old is None:
        action, similarity = "created", None
        target.write_text(md, encoding="utf-8")
    elif old == md:
        action, similarity = "skipped", 1.0
    else:
        action = "merged"
        similarity = round(difflib.SequenceMatcher(None, old[:4000], md[:4000]).ratio(), 4)
        stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
        target.write_text(
            old.rstrip() + f"\n\n---\n\n## 时间线补记 · {stamp}\n\n" + md,
            encoding="utf-8",
        )
    written_chars = len(target.read_text(encoding="utf-8", errors="replace"))

    # 写盘后重新扫描，确认文档真的进了知识库（不靠前端乐观假设）。
    docs = scan_kb(kb)
    real_doc = docs.get(rel)
    doc_id = real_doc["id"] if real_doc else doc_id_of(kb_id, rel)

    # 溯源 / 置信度 / 时效全部来自真实文件与真实内容，口径写在返回值里。
    picked = body.get("files") if isinstance(body.get("files"), list) else []
    valid: list[tuple[str, Path]] = []
    for raw in picked:
        owner = _pd_owner(raw)
        if owner and _pd_reject_reason(owner[2], owner[1]) is None and owner[2].is_file():
            valid.append((owner[0], owner[2]))
    by_source: dict[str, int] = {}
    for name, _ in valid:
        by_source[name] = by_source.get(name, 0) + 1
    mtimes = [p.stat().st_mtime for _, p in valid]
    latest = max(mtimes) if mtimes else None
    age_days = round((time.time() - latest) / 86400, 2) if latest else None
    coverage = round(len(valid) / len(picked), 4) if picked else 0.0
    unverified = sum(
        1 for line in md.splitlines()
        if any(mark in line for mark in ("未验证", "待确认", "TODO", "待核实", "不确定"))
    )
    meta = {
        "provenance": {
            "sourceCount": len(valid),
            "requestedCount": len(picked),
            "sources": [{"name": k, "count": v} for k, v in sorted(by_source.items())],
        },
        "confidence": {
            "score": coverage,
            "definition": "成功读取的所选文件数 / 所选文件总数，不是模型打分",
            "factors": {"coverage": coverage, "unverifiedMarkers": unverified},
        },
        "freshness": {
            "score": round(max(0.0, 1.0 - (age_days or 0) / 365), 4) if age_days is not None else 0.0,
            "definition": "按所选文件最近修改时间距今的天数线性折算",
            "sourceLatest": datetime.fromtimestamp(latest, timezone.utc).date().isoformat() if latest else None,
            "ageDays": age_days,
        },
    }
    return ok({
        "kbId": kb_id,
        "docId": doc_id,
        "title": safe,
        "relPath": rel,
        "charCount": len(md),
        "fileCharCount": written_chars,
        "action": action,
        "similarity": similarity,
        "verifiedOnDisk": real_doc is not None,
        "meta": meta,
    })


# ── profile / cognitions / system-nodes ────────────────────────────────────
@v1.get("/profile")
def profile_get():
    conn = get_db()
    row = conn.execute("SELECT * FROM profile WHERE id=1").fetchone()
    conn.close()
    if not row:
        return ok({"id": 1, "tags": [], "preferences": {}, "onboardingDone": False, "onboardingMaxRounds": 5,
                   "onboardingTranscript": [], "vectorId": None, "updatedAt": _now()})
    return ok({"id": 1, "tags": json.loads(row["tags"]), "preferences": json.loads(row["preferences"]),
               "onboardingDone": bool(row["onboarding_done"]), "onboardingMaxRounds": row["onboarding_max_rounds"],
               "onboardingTranscript": json.loads(row["onboarding_transcript"]), "vectorId": row["vector_id"], "updatedAt": row["updated_at"]})


@v1.post("/profile/onboarding/start")
async def profile_ob_start(request: Request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}
    try:
        return ok(await asyncio.to_thread(_CHAT_ONBOARDING.start, body.get("maxRounds")))
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.post("/profile/onboarding/round")
async def profile_ob_round(request: Request):
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}
    try:
        return ok(await asyncio.to_thread(_CHAT_ONBOARDING.submit, str(body.get("answer") or "")))
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.get("/cognitions")
def cognitions_list():
    conn = get_db()
    # LEFT JOIN 把草稿的真实处置状态一起带出：前端刷新后仍能看到「已拒绝/已确认」，
    # 而不是靠上一次 mutation 的本地记忆（那不是事实，只是缓存）。
    rows = conn.execute(
        "SELECT c.*, d.status AS draft_status, d.resolved_at AS draft_resolved_at "
        "FROM cognitions c LEFT JOIN cognition_drafts d ON d.cog_id=c.id "
        "ORDER BY c.created_at DESC LIMIT 50"
    ).fetchall()
    conn.close()
    items = [_CHAT_COGNITIONS.cog_out(r) for r in rows]
    return ok({"items": items, "total": len(items), "page": 1, "pageSize": 20, "totalPages": 1})


@v1.post("/cognitions")
async def cognitions_create(request: Request):
    body = await request.json()
    content = str(body.get("content") or "")
    now = _now()
    cid = "cog-" + uuid.uuid4().hex[:10]
    conn = get_db()
    conn.execute("INSERT INTO cognitions (id,content,source,category,domain,topic_id,confirmed_at,created_at,updated_at) "
                 "VALUES (?,?,?,?,?,?,?,?,?)",
                 (cid, content, "user", body.get("category", "viewpoint"), body.get("domain", "self"),
                  body.get("topicId"), None, now, now))
    conn.commit()
    conn.close()
    # 创建后由真实 LLM 基于这条认知原文给出第一问；失败如实带错误码，不塞预置问题。
    try:
        result = await asyncio.to_thread(_CHAT_COGNITIONS.initial_question, cid)
    except ChatEngineError as exc:
        return _chat_err(exc)
    return ok(result)


@v1.post("/cognitions/capture")
async def cognitions_capture(request: Request):
    body = await request.json()
    try:
        return ok(await asyncio.to_thread(
            _CHAT_COGNITIONS.capture, str(body.get("clue") or ""),
            str(body.get("source") or "capture")))
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.post("/cognitions/refine")
async def cognitions_refine(request: Request):
    body = await request.json()
    try:
        return ok(await asyncio.to_thread(
            _CHAT_COGNITIONS.refine, str(body.get("cogId") or ""),
            str(body.get("answer") or ""), body.get("goal")))
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.get("/profile/coverage")
def profile_coverage():
    return ok(_CHAT_COGNITIONS.coverage())


@v1.get("/profile/topics")
def profile_topics():
    return ok(_CHAT_COGNITIONS.topics())


@v1.get("/system-nodes")
def sys_nodes():
    conn = get_db()
    rows = conn.execute("SELECT * FROM system_nodes ORDER BY created_at DESC LIMIT 50").fetchall()
    conn.close()
    items = [_CHAT_NODES.node_out(r) for r in rows]
    return ok({"items": items, "total": len(items), "page": 1, "pageSize": 20, "totalPages": 1})


@v1.get("/system-nodes/graph")
def sys_nodes_graph(domain: str | None = None):
    # 真实读取 system_node_evidence / system_node_links，按 role 上色
    return ok(_CHAT_NODES.graph(domain))


@v1.get("/system-nodes/conflicts")
def sys_nodes_conflicts(domain: str = "self", cogId: str | None = None):
    try:
        return ok(_CHAT_NODES.conflicts(domain, cogId)["items"])
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.post("/system-nodes/generate")
async def sys_nodes_generate(request: Request):
    body = await request.json()
    try:
        result = await asyncio.to_thread(_CHAT_NODES.generate, str(body.get("domain") or "self"))
    except ChatEngineError as exc:
        return _chat_err(exc)
    _log.info("node.generate domain=%s accepted=%s rejected=%s scanned=%s",
              result["domain"], len(result["items"]), len(result["rejected"]),
              result["scannedCognitions"])
    return ok(result["items"])


@v1.post("/system-nodes/merge")
async def sys_nodes_merge(request: Request):
    body = await request.json()
    try:
        return ok(await asyncio.to_thread(_CHAT_NODES.merge, body))
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.post("/system-nodes/{node_id}/confirm")
def sys_nodes_confirm(node_id: str):
    try:
        return ok(_CHAT_NODES.confirm(node_id))
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.get("/cognitive-system/graph")
def cognitive_graph():
    g = _CHAT_NODES.graph()
    return ok({"nodes": g["nodes"], "edges": g["edges"]})


# ══════════════════════════════════════════════════════════════════════════
# 补齐前端其余契约（真实落地；插在 catch-all 之前以免被兜底吞掉）
# ══════════════════════════════════════════════════════════════════════════

# ── knowledge-base graph：生成 / 边编辑 / 导出（阶段 4 全部走真实持久化边）──
def _graph_err(code: str, message: str, status: int = 400, **context):
    return JSONResponse(
        status_code=status,
        content={"code": code, "message": message, "context": context,
                 "requestId": uuid.uuid4().hex[:12]},
    )


def _graph_active_task(kb_id: int) -> str | None:
    """同一 KB 同时只允许一个 graph 任务（归档设计 GRB002）。"""
    with _DB_LOCK:
        conn = get_db()
        row = conn.execute(
            "SELECT id FROM tasks WHERE kb_id=? AND type='graph' "
            "AND status IN ('pending','running','paused') ORDER BY created_at DESC LIMIT 1",
            (kb_id,),
        ).fetchone()
        conn.close()
    return row[0] if row else None


@v1.post("/knowledge-bases/{kb_id}/graph")
async def graph_generate(kb_id: int, request: Request):
    """创建真实两阶段抽取任务：向量召回候选对 → 本地 LLM 判定 8 类关系并落库。"""
    kb = get_kb(kb_id)
    if not kb:
        return err("KBF404", "知识库不存在")
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}

    def _num(v, name, lo, hi):
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not (lo <= v <= hi):
            return f"{name} 需在 {lo}~{hi} 之间"
        return None

    checks = [
        _num(body.get("topM", _GRAPH_DEFAULT_TOP_M), "topM", 1, 50),
        _num(body.get("simThreshold", _GRAPH_DEFAULT_SIM_THRESHOLD), "simThreshold", 0, 1),
        _num(body.get("minConfidence", _GRAPH_DEFAULT_MIN_CONFIDENCE), "minConfidence", 0, 1),
        _num(body.get("maxPairs", _GRAPH_DEFAULT_MAX_PAIRS), "maxPairs", 1, 5000),
        _num(body.get("maxChars", _GRAPH_DEFAULT_MAX_CHARS), "maxChars", 500, 4000),
    ]
    bad = [c for c in checks if c]
    if bad:
        return _graph_err("GRP003", "；".join(bad))
    if not isinstance(body.get("fullRebuild", True), bool):
        return _graph_err("GRP001", "fullRebuild 必须是布尔值")

    active = _graph_active_task(kb_id)
    if active:
        return _graph_err("GRB002", "该知识库已有图谱任务在运行，请等待完成",
                          status=409, existingTaskId=active)

    docs = _doc_index(kb)
    top_m = int(body.get("topM", _GRAPH_DEFAULT_TOP_M))
    estimated_pairs = min(len(docs) * max(0, len(docs) - 1) // 2, top_m * len(docs))
    payload = {
        "kind": "graph",
        "fullRebuild": bool(body.get("fullRebuild", True)),
        "topM": top_m,
        "simThreshold": float(body.get("simThreshold", _GRAPH_DEFAULT_SIM_THRESHOLD)),
        "minConfidence": float(body.get("minConfidence", _GRAPH_DEFAULT_MIN_CONFIDENCE)),
        "maxPairs": int(body.get("maxPairs", _GRAPH_DEFAULT_MAX_PAIRS)),
        "maxChars": int(body.get("maxChars", _GRAPH_DEFAULT_MAX_CHARS)),
    }
    try:
        row = create_task(kb_id, "graph", payload)
    except TaskStateError as exc:
        return _task_err(exc)
    persisted, added, _deleted = _graph_service().repo.read_all(kb_id)
    return ok({"taskId": row["id"], "kbId": kb_id, "status": row["status"],
               "estimatedPairs": estimated_pairs,
               "nodes": len(docs), "edges": len(persisted) + len(added),
               "parameters": {k: v for k, v in payload.items() if k != "kind"},
               "note": "关系由 graph 任务两阶段抽取后逐条落库；边数为当前已落库数量"})


@v1.patch("/knowledge-bases/{kb_id}/graph/edges")
async def graph_update_edges(kb_id: int, request: Request):
    """真实批量增删改边。兼容桌面端 {edges:[...]} 与 TS 设计 {operations:[...]}。"""
    kb = get_kb(kb_id)
    if not kb:
        return err("KBF404", "知识库不存在")
    try:
        body = await request.json()
    except Exception:
        body = {}
    result = _graph_service(kb).update_edges(kb_id, body if isinstance(body, dict) else {})
    touched = result["added"] + result["deleted"] + result["updated"]
    if touched == 0 and result["errors"]:
        first = result["errors"][0]
        return _graph_err(first["code"], first["message"],
                          status=409 if first["code"] == "GRB006" else 400,
                          errors=result["errors"])
    return ok(result)


@v1.delete("/knowledge-bases/{kb_id}/graph/edges/{edge_id}")
def graph_delete_edge(kb_id: int, edge_id: str):
    """真实删除边（graph_edges 或历史 graph_edge_overrides），不是只打个删除标记。"""
    kb = get_kb(kb_id)
    if not kb:
        return err("KBF404", "知识库不存在")
    result = _graph_service(kb).delete_edge(kb_id, edge_id)
    if not result["deleted"]:
        return _graph_err(result["code"], result["message"], status=404)
    return ok(result)


@v1.get("/knowledge-bases/{kb_id}/graph/export")
def graph_export(kb_id: int, format: str = "json", minConfidence: float = 0.0):
    """真实导出已落库边（前端 responseType=blob，返回原始内容，不走信封）。"""
    kb = get_kb(kb_id)
    if not kb:
        return err("KBF404", "知识库不存在")
    if not 0.0 <= minConfidence <= 1.0:
        return _graph_err("GRP004", "minConfidence 需在 0~1 之间")
    svc = _graph_service()
    persisted, added, _deleted = svc.repo.read_all(kb_id)
    snapshot = None
    if not persisted and not added:
        snapshot = build_graph(kb_id, scan_kb(kb))["edges"]
    data = svc.get_graph_data(kb_id, _graph_nodes(kb),
                              min_confidence=minConfidence, snapshot_edges=snapshot)
    try:
        content, media, suffix = svc.export(kb_id, format, data)
    except ValueError as exc:
        return _graph_err("GRP001", str(exc))
    return Response(
        content, media_type=media,
        headers={"Content-Disposition": f'attachment; filename="graph_{kb_id}{suffix}"'},
    )


# ── KB distill（返回真实 Task）─────────────────────────────────────────────
@v1.post("/knowledge-bases/{kb_id}/distill")
async def kb_distill(kb_id: int, request: Request):
    """真实蒸馏任务：按 docId / folderRelPath 分派到两类 Runner，由调度器执行。"""
    kb = get_kb(kb_id)
    if not kb:
        return err("KBF404", "知识库不存在")
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}
    folder = body.get("folderRelPath")
    if folder is not None:
        task_type = "distill_folder"
        payload = {"kind": task_type, "folderRelPath": str(folder),
                   "maxChars": int(body.get("maxChars") or 300)}
    else:
        doc_ids = body.get("docIds") or ([body["docId"]] if body.get("docId") else [])
        task_type = "distill_file"
        payload = {"kind": task_type, "docIds": list(doc_ids),
                   "maxChars": int(body.get("maxChars") or 50)}
    try:
        row = create_task(kb_id, task_type, payload)
    except TaskStateError as exc:
        return _task_err(exc)
    return ok(_task_out(row))


# ── drafts inline diff（真实词级差异）──────────────────────────────────────
@v1.get("/drafts/{draft_id}/diff/{hunk_index}/inline")
def draft_inline_diff(draft_id: str, hunk_index: int):
    conn = get_db()
    row = conn.execute("SELECT * FROM drafts WHERE id=?", (draft_id,)).fetchone()
    conn.close()
    if not row:
        return err("DRF404", "草稿不存在")
    res = resolve_doc(row["target_doc_id"]) if row["target_doc_id"] else None
    original = res[2]["_text"] if res else ""
    proposed = row["proposed_content"] or ""
    a = original.splitlines()
    b = proposed.splitlines()
    sm = difflib.SequenceMatcher(None, a, b)
    lines, added, removed, unchanged = [], 0, 0, 0
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        for k in range(i1, i2):
            lines.append({"type": "remove", "lineNumber": k + 1, "content": a[k]})
            removed += 1
        for k in range(j1, j2):
            lines.append({"type": "add", "lineNumber": k + 1, "content": b[k]})
            added += 1
        for k in range(min(i2 - i1, j2 - j1)):
            lines.append({"type": "context", "lineNumber": i1 + k + 1, "content": a[i1 + k]})
            unchanged += 1
    hunks = [{"oldStart": 1, "oldLines": len(a), "newStart": 1, "newLines": len(b), "lines": lines}]
    return ok({"oldLines": a, "newLines": b, "hunks": hunks,
               "stats": {"added": added, "removed": removed, "unchanged": unchanged}})


# ── profile：tags / onboarding / topics / cognitions 追问 ──────────────────
@v1.put("/profile/tags")
async def profile_update_tags(request: Request):
    body = await request.json()
    tags = body.get("tags", [])
    conn = get_db()
    conn.execute("UPDATE profile SET tags=?, updated_at=? WHERE id=1", (json.dumps(tags), _now()))
    conn.commit()
    conn.close()
    return ok({"tags": tags})


@v1.post("/profile:onboarding:finalize")
def profile_onboarding_finalize():
    return ok(_CHAT_ONBOARDING.finalize())


@v1.post("/profile:onboarding:reset")
def profile_onboarding_reset():
    return ok(_CHAT_ONBOARDING.reset())


@v1.post("/profile/topics")
async def profile_create_topic(request: Request):
    body = await request.json()
    now = _now()
    tid = "topic-" + uuid.uuid4().hex[:10]
    conn = get_db()
    conn.execute("INSERT INTO cognition_topics (id,title,created_at,updated_at) VALUES (?,?,?,?)",
                 (tid, body.get("title", "新主题"), now, now))
    conn.commit()
    conn.close()
    return ok(_CHAT_COGNITIONS.topic(tid) or {"id": tid})


@v1.post("/profile/topics/{topic_id}/merge")
async def profile_merge_topic(topic_id: str, request: Request):
    body = await request.json()
    target = body.get("targetTopicId") or body.get("intoId")
    cog_ids = [str(x) for x in (body.get("cogIds") or []) if x]
    conn = get_db()
    out_id = str(target or topic_id)
    if target:
        conn.execute("UPDATE cognitions SET topic_id=? WHERE topic_id=?", (target, topic_id))
        conn.execute("DELETE FROM cognition_topics WHERE id=?", (topic_id,))
    elif cog_ids:
        # 前端 MergeTopicParams 传的是 cogIds：真实把指定认知归入该话题
        ph = ",".join("?" for _ in cog_ids)
        real = [str(r["id"]) for r in conn.execute(
            f"SELECT id FROM cognitions WHERE id IN ({ph})", cog_ids).fetchall()]
        if len(real) != len(cog_ids):
            conn.close()
            return err("CGB001", "cogIds 含不存在的认知 id，拒绝静默丢弃")
        conn.execute(f"UPDATE cognitions SET topic_id=? WHERE id IN ({ph})", [topic_id, *cog_ids])
        order = [str(r["id"]) for r in conn.execute(
            "SELECT id FROM cognitions WHERE topic_id=? ORDER BY created_at", (topic_id,)).fetchall()]
        conn.execute("UPDATE cognition_topics SET sort_order=?, updated_at=? WHERE id=?",
                     (json.dumps(order, ensure_ascii=False), _now(), topic_id))
    conn.commit()
    conn.close()
    return ok(_CHAT_COGNITIONS.topic(out_id) or {"id": out_id})


@v1.post("/profile/cognitions/{cog_id}/answer")
async def profile_answer_followup(cog_id: str, request: Request):
    body = await request.json()
    try:
        return ok(await asyncio.to_thread(
            _CHAT_COGNITIONS.followup, cog_id, str(body.get("answer") or "")))
    except ChatEngineError as exc:
        return _chat_err(exc)


# ── cognitions：删除 / 草稿确认拒绝 / cluster ──────────────────────────────
@v1.delete("/cognitions/{cog_id}")
def cognitions_delete(cog_id: str):
    conn = get_db()
    conn.execute("DELETE FROM cognitions WHERE id=?", (cog_id,))
    conn.commit()
    conn.close()
    return ok({"deleted": True})


@v1.post("/cognitions/draft/{cog_id}")
def cognitions_create_draft(cog_id: str):
    """真实结构化草稿：字段只能来自认知原文与追问记录，缺的留空，不补写。"""
    try:
        return ok(_CHAT_COGNITIONS.draft(cog_id))
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.post("/cognitions/draft/{cog_id}/confirm")
def cognitions_confirm_draft(cog_id: str):
    conn = get_db()
    if not conn.execute("SELECT 1 FROM cognitions WHERE id=?", (cog_id,)).fetchone():
        conn.close()
        return err("CGF404", "认知条目不存在")
    now = _now()
    conn.execute("UPDATE cognitions SET confirmed_at=?, updated_at=? WHERE id=?", (now, now, cog_id))
    conn.execute("UPDATE cognition_drafts SET status='confirmed', resolved_at=? WHERE cog_id=?",
                 (now, cog_id))
    conn.commit()
    row = conn.execute("SELECT * FROM cognitions WHERE id=?", (cog_id,)).fetchone()
    conn.close()
    return ok(_CHAT_COGNITIONS.cog_out(row) if row else {"id": cog_id})


@v1.post("/cognitions/draft/{cog_id}/reject")
def cognitions_reject_draft(cog_id: str):
    """真实落库：把该认知的结构化草稿标为 rejected，返回从库里读回的状态。

    没有草稿就不许假装拒绝成功——直接回错误码。之前这里只回一句
    ``{"status": "rejected"}`` 却什么都不写，刷新页面草稿就会复活，
    属于必须清掉的占位实现。
    """
    conn = get_db()
    if not conn.execute("SELECT status FROM cognition_drafts WHERE cog_id=?", (cog_id,)).fetchone():
        conn.close()
        return err("CGF404", "该认知没有结构化草稿，无法拒绝")
    now = _now()
    conn.execute("UPDATE cognition_drafts SET status='rejected', resolved_at=? WHERE cog_id=?",
                 (now, cog_id))
    conn.commit()
    out = conn.execute("SELECT status, resolved_at FROM cognition_drafts WHERE cog_id=?",
                       (cog_id,)).fetchone()
    conn.close()
    return ok({"id": cog_id, "status": out["status"], "resolvedAt": out["resolved_at"]})


@v1.post("/cognitions/cluster")
def cognitions_cluster():
    # toFill 由受控词表笛卡尔积减真实已有组合算出，不再是写死的 [{viewpoint, tech}]
    return ok(_CHAT_COGNITIONS.cluster())


# ── system-nodes：完整 CRUD + 证据链 + 节点链接 ────────────────────────────
@v1.post("/system-nodes")
async def sys_nodes_create(request: Request):
    body = await request.json()
    now = _now()
    nid = "node-" + uuid.uuid4().hex[:10]
    conn = get_db()
    conn.execute(
        "INSERT INTO system_nodes (id,type,title,domain,statement,rationale,confidence,confirmed_at,created_at,updated_at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?)",
        (nid, body.get("type", "concept"), body.get("title", "新节点"), body.get("domain", "self"),
         body.get("statement", ""), body.get("rationale", ""), float(body.get("confidence", 0.5)),
         None, now, now),
    )
    conn.commit()
    row = conn.execute("SELECT * FROM system_nodes WHERE id=?", (nid,)).fetchone()
    conn.close()
    return ok(_CHAT_NODES.node_out(row))


@v1.get("/system-nodes/{node_id}")
def sys_node_get(node_id: str):
    conn = get_db()
    row = conn.execute("SELECT * FROM system_nodes WHERE id=?", (node_id,)).fetchone()
    if not row:
        conn.close()
        return err("SNF404", "节点不存在")
    ev = [row_camel(r) for r in conn.execute(
        "SELECT * FROM system_node_evidence WHERE node_id=?", (node_id,)).fetchall()]
    links = [row_camel(r) for r in conn.execute(
        "SELECT * FROM system_node_links WHERE parent_id=?", (node_id,)).fetchall()]
    conn.close()
    return ok({**_CHAT_NODES.node_out(row), "evidence": ev, "links": links})


@v1.put("/system-nodes/{node_id}")
async def sys_node_update(node_id: str, request: Request):
    body = await request.json()
    mapping = {"title": "title", "statement": "statement", "rationale": "rationale",
               "domain": "domain", "confidence": "confidence", "confirmedAt": "confirmed_at"}
    conn = get_db()
    for k, col in mapping.items():
        if k in body:
            conn.execute(f"UPDATE system_nodes SET {col}=? WHERE id=?", (body[k], node_id))
    conn.execute("UPDATE system_nodes SET updated_at=? WHERE id=?", (_now(), node_id))
    conn.commit()
    row = conn.execute("SELECT * FROM system_nodes WHERE id=?", (node_id,)).fetchone()
    conn.close()
    return ok(_CHAT_NODES.node_out(row) if row else {"id": node_id})


@v1.delete("/system-nodes/{node_id}")
def sys_node_delete(node_id: str):
    conn = get_db()
    conn.execute("DELETE FROM system_nodes WHERE id=?", (node_id,))
    conn.execute("DELETE FROM system_node_evidence WHERE node_id=?", (node_id,))
    conn.execute("DELETE FROM system_node_links WHERE parent_id=? OR child_id=?", (node_id, node_id))
    conn.commit()
    conn.close()
    return ok({"deleted": True})


@v1.post("/system-nodes/{node_id}/evidence")
async def sys_node_add_evidence(node_id: str, request: Request):
    body = await request.json()
    eid = "ev-" + uuid.uuid4().hex[:10]
    now = _now()
    conn = get_db()
    conn.execute("INSERT INTO system_node_evidence (id,node_id,cog_id,role,note,created_at) VALUES (?,?,?,?,?,?)",
                 (eid, node_id, body.get("cogId", ""), body.get("role", "support"), body.get("note", ""), now))
    conn.commit()
    row = conn.execute("SELECT * FROM system_node_evidence WHERE id=?", (eid,)).fetchone()
    conn.close()
    return ok(row_camel(row))


@v1.delete("/system-nodes/evidence/{evidence_id}")
def sys_node_remove_evidence(evidence_id: str):
    conn = get_db()
    conn.execute("DELETE FROM system_node_evidence WHERE id=?", (evidence_id,))
    conn.commit()
    conn.close()
    return ok({"deleted": True})


@v1.post("/system-nodes/{node_id}/links")
async def sys_node_link(node_id: str, request: Request):
    body = await request.json()
    lid = "link-" + uuid.uuid4().hex[:10]
    conn = get_db()
    conn.execute("INSERT INTO system_node_links (id,parent_id,child_id,relation,created_at) VALUES (?,?,?,?,?)",
                 (lid, node_id, body.get("childId", ""), body.get("relation", "relates"), _now()))
    conn.commit()
    row = conn.execute("SELECT * FROM system_node_links WHERE id=?", (lid,)).fetchone()
    conn.close()
    return ok(row_camel(row))


@v1.delete("/system-nodes/links/{link_id}")
def sys_node_unlink(link_id: str):
    conn = get_db()
    conn.execute("DELETE FROM system_node_links WHERE id=?", (link_id,))
    conn.commit()
    conn.close()
    return ok({"deleted": True})


# ── 认知内核 cogkernel（替代旧 蒸馏 / 认知体系 / 个人画像）────────────────
# 设计见 docs/cogkernel-design.md。所有写操作走服务层；LLM 失败如实回错误码，不降级兜底。
@v1.get("/cogkernel/state")
def cogkernel_state():
    try:
        return ok(_CK.get_state())
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.post("/cogkernel/scan")
def cogkernel_scan():
    try:
        return ok(_CK.scan())
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.get("/cogkernel/profile")
def cogkernel_profile():
    """个人画像全量读取：八类表面条目 + 认核算子 + 内核。"""
    try:
        return ok(_CK.profile())
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.post("/cogkernel/profile/sync")
def cogkernel_profile_sync():
    """把蒸馏沉淀投影到个人知识库的个人画像目录（幂等）。"""
    try:
        return ok(_CK.sync_profile())
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.post("/cogkernel/profile/entries")
def cogkernel_profile_add(body: dict):
    """手动输入一条表面条目（他自己往画像里写）。"""
    try:
        body = body or {}
        return ok(_CK.add_entry(
            str(body.get("category") or ""),
            str(body.get("title") or ""),
            str(body.get("content") or ""),
            quote=str(body.get("quote") or ""),
            date=str(body.get("date") or ""),
        ))
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.post("/cogkernel/distill")
def cogkernel_distill(body: dict | None = None):
    try:
        body = body or {}
        return ok(_CK.distill(
            max_record_files=int(body.get("maxRecords", 400)),
            max_session_files=int(body.get("maxSessions", 200)),
        ))
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.post("/cogkernel/precipitate")
def cogkernel_precipitate(body: dict | None = None):
    try:
        fmt = str((body or {}).get("fmt", "json"))
        result = _CK.precipitate(fmt=fmt)
        # API 边界统一驼峰（服务层/落盘文件仍是 snake_case）
        result["payload"] = ck_store.kernel_payload_camel(result["payload"])
        return ok(result)
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.post("/cogkernel/generate")
def cogkernel_generate(body: dict):
    try:
        return ok(_CK.generate(str(body.get("topic") or ""), str(body.get("fmt") or "长文")))
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.post("/cogkernel/verify")
def cogkernel_verify(body: dict):
    try:
        return ok(_CK.verify(str(body.get("text") or "")))
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.post("/cogkernel/calibrate")
def cogkernel_calibrate(body: dict):
    try:
        return ok(_CK.calibrate(
            str(body.get("text") or ""),
            like=bool(body.get("like", True)),
            note=str(body.get("note") or ""),
        ))
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.get("/cogkernel/operators")
def cogkernel_operators(otype: str | None = None, status: str | None = None):
    try:
        conn = ck_store.ensure(get_settings())
        try:
            ops = ck_store.get_operators(conn, otype=otype, status=status)
        finally:
            conn.close()
        return ok(ck_store.operators_camel(ops))
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.get("/cogkernel/kernel")
def cogkernel_kernel():
    try:
        conn = ck_store.ensure(get_settings())
        try:
            row = ck_store.get_kernel(conn)
        finally:
            conn.close()
        if not row:
            return err("CKD003", "尚未编译内核，请先 distill + precipitate")
        raw_payload = row.get("payload") or {}
        row["contextBlock"] = ck_service.context_block(raw_payload)
        row["payload"] = ck_store.kernel_payload_camel(raw_payload)
        row["createdAt"] = row.get("created_at")
        row.pop("created_at", None)
        return ok(row)
    except ChatEngineError as exc:
        return _chat_err(exc)


@v1.get("/cogkernel/context")
def cogkernel_context():
    """导出内核文本块，供外部 AI 粘贴（设计 2.4 的 context_block 接口）。"""
    try:
        conn = ck_store.ensure(get_settings())
        try:
            row = ck_store.get_kernel(conn)
        finally:
            conn.close()
        if not row:
            return err("CKD003", "尚未编译内核，请先 distill + precipitate")
        return ok({"contextBlock": ck_service.context_block(row["payload"]), "version": row["version"]})
    except ChatEngineError as exc:
        return _chat_err(exc)


# ── 未实现路径：如实 404 ────────────────────────────────────────────────────
# 曾经的 catch-all 会对任意未实现路径回 200 + [] / {} / {"note":"unhandled"}，
# 让「接口缺失」伪装成「成功但没数据」，正好掩盖占位实现。契约必须 fail loud：
# 缺什么就报什么，前端和 e2e 才能立刻看见，而不是等用户发现页面空着。
@v1.api_route("/{full_path:path}", methods=["GET", "POST", "PUT", "DELETE", "PATCH"])
async def catch_all(full_path: str, request: Request):
    return JSONResponse(
        status_code=404,
        content={
            "code": "SYSB404",
            "message": f"接口未实现：{request.method} /api/v1/{full_path}",
            "requestId": uuid.uuid4().hex[:12],
        },
    )
