"""认知内核独立存储：self-kb/self_kb.db（与通用 KB 的 know_v1.db 物理隔离）。

三张表承载"他这个人"的操作规则，而非他的内容：
- ck_events   真实事件锚（每条算子需 ≥ ck_event_anchor_min 条才 established）
- ck_operators认知算子（8 类操作规则）+ 事件锚 + 状态
- ck_kernel   编译产物（system_instruction / constraints / voice_model / stance_index / tension_set）

全部走 SQLite + 行工厂；复用项目纪律：阈值从 config 取，路径从 config 取。
"""
from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from know_rag.config import Settings, get_settings


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def db_path(settings: Settings | None = None) -> Path:
    s = settings or get_settings()
    p = Path(s.self_kb_dir) / "self_kb.db"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def connect(settings: Settings | None = None) -> sqlite3.Connection:
    conn = sqlite3.connect(str(db_path(settings)))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


_SCHEMA = """
CREATE TABLE IF NOT EXISTS ck_events (
    id TEXT PRIMARY KEY,
    date TEXT DEFAULT '',
    domain TEXT DEFAULT 'self',
    description TEXT NOT NULL,
    source_ref TEXT DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ck_operators (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    rule TEXT NOT NULL,
    source_ref TEXT DEFAULT '',
    event_anchor_ids TEXT DEFAULT '[]',
    confidence REAL DEFAULT 0.5,
    status TEXT DEFAULT 'pending',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ck_kernel (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    version INTEGER NOT NULL,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ck_entries (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    quote TEXT DEFAULT '',
    date TEXT DEFAULT '',
    tool TEXT DEFAULT '',
    source_ref TEXT DEFAULT '',
    entry_no INTEGER,
    origin TEXT DEFAULT 'distill',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(category, title)
);
CREATE INDEX IF NOT EXISTS idx_ck_entries_category ON ck_entries(category);
CREATE INDEX IF NOT EXISTS idx_ck_operators_type ON ck_operators(type);
CREATE INDEX IF NOT EXISTS idx_ck_operators_status ON ck_operators(status);
"""


def init_ck(conn: sqlite3.Connection) -> None:
    conn.executescript(_SCHEMA)
    conn.commit()


def ensure(settings: Settings | None = None) -> sqlite3.Connection:
    conn = connect(settings)
    init_ck(conn)
    return conn


# ── events ────────────────────────────────────────────────────────────────
def upsert_event(conn: sqlite3.Connection, *, description: str, date: str = "",
                 domain: str = "self", source_ref: str = "") -> str:
    eid = "ev-" + uuid.uuid4().hex[:10]
    now = _now()
    conn.execute(
        "INSERT OR IGNORE INTO ck_events (id,date,domain,description,source_ref,created_at) "
        "VALUES (?,?,?,?,?,?)",
        (eid, date, domain, description, source_ref, now),
    )
    conn.commit()
    return eid


def get_events(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute("SELECT * FROM ck_events ORDER BY created_at DESC").fetchall()
    return [dict(r) for r in rows]


def event_id_by_description(conn: sqlite3.Connection, description: str) -> str | None:
    row = conn.execute(
        "SELECT id FROM ck_events WHERE description=? LIMIT 1", (description,)
    ).fetchone()
    return str(row["id"]) if row else None


# ── operators ─────────────────────────────────────────────────────────────
def _status_for(anchor_count: int, event_anchor_min: int | None) -> str | None:
    """按「累加后」的真实锚点数算 status；未提供阈值时返回 None（不擅自判定）。"""
    if event_anchor_min is None:
        return None
    return "established" if anchor_count >= int(event_anchor_min) else "pending"


def upsert_operators(conn: sqlite3.Connection, operators: list[dict],
                     event_anchor_min: int | None = None) -> list[str]:
    """批量写入算子；同 (type, rule) 去重（已存在则**累加**锚点 + 取最大 confidence）。

    分批蒸馏时同一条算子可能多次出现（不同批次抽到），必须做并集而非覆盖，
    否则后续批次会抹掉前批锚定的事件。

    ⚠ 事件锚定铁律的关键：status 必须按**累加后**的锚点数重算，不能用调用方
    传来的「单批次内」status。否则同一算子在 A 批锚 1 条、B 批锚 2 条，累加到
    3 条却仍停在 pending，永远进不了 precipitate。传入 event_anchor_min 即启用重算。

    operators 每项：{type, rule, event_anchor_ids:list, source_ref, confidence, status}
    返回新写入/更新的算子 id 列表。
    """
    ids: list[str] = []
    now = _now()
    for op in operators:
        rule = str(op.get("rule") or "").strip()
        if not rule:
            continue
        otype = str(op.get("type") or "").strip()
        anchor = list(op.get("event_anchor_ids") or [])
        existing = conn.execute(
            "SELECT id, event_anchor_ids, confidence FROM ck_operators WHERE type=? AND rule=?",
            (otype, rule),
        ).fetchone()
        if existing:
            oid = str(existing["id"])
            # 并集累加锚点
            try:
                prior = set(json.loads(existing["event_anchor_ids"] or "[]"))
            except Exception:
                prior = set()
            merged = sorted(prior | set(anchor))
            merged_conf = max(float(existing["confidence"] or 0.5), float(op.get("confidence", 0.5)))
            recalculated = _status_for(len(merged), event_anchor_min)
            if recalculated is not None:
                conn.execute(
                    "UPDATE ck_operators SET event_anchor_ids=?, confidence=?, status=?, updated_at=? WHERE id=?",
                    (json.dumps(merged, ensure_ascii=False), merged_conf, recalculated, now, oid),
                )
            else:
                conn.execute(
                    "UPDATE ck_operators SET event_anchor_ids=?, confidence=?, updated_at=? WHERE id=?",
                    (json.dumps(merged, ensure_ascii=False), merged_conf, now, oid),
                )
        else:
            oid = "op-" + uuid.uuid4().hex[:10]
            anchor_json = json.dumps(anchor, ensure_ascii=False)
            recalculated = _status_for(len(anchor), event_anchor_min) or str(op.get("status", "pending"))
            conn.execute(
                "INSERT INTO ck_operators (id,type,rule,source_ref,event_anchor_ids,confidence,status,created_at,updated_at) "
                "VALUES (?,?,?,?,?,?,?,?,?)",
                (oid, otype, rule, str(op.get("source_ref") or ""),
                 anchor_json, float(op.get("confidence", 0.5)),
                 recalculated, now, now),
            )
        ids.append(oid)
    conn.commit()
    return ids


def recompute_statuses(conn: sqlite3.Connection, event_anchor_min: int) -> int:
    """全表按当前真实锚点数重算 status，返回被修正的行数。

    存在的意义：修复历史脏数据（早期版本跨批次累加未改 status 留下的 pending），
    也让「事件锚定铁律」在任意一次 distill 后都是**全表一致**的，而不是只对新写入的行成立。
    """
    threshold = int(event_anchor_min)
    changed = 0
    for row in conn.execute("SELECT id, event_anchor_ids, status FROM ck_operators").fetchall():
        try:
            anchors = json.loads(row["event_anchor_ids"] or "[]")
        except Exception:
            anchors = []
        expected = "established" if len(anchors) >= threshold else "pending"
        if str(row["status"]) != expected:
            conn.execute(
                "UPDATE ck_operators SET status=?, updated_at=? WHERE id=?",
                (expected, _now(), row["id"]),
            )
            changed += 1
    if changed:
        conn.commit()
    return changed


def get_operators(conn: sqlite3.Connection, *, otype: str | None = None,
                  status: str | None = None) -> list[dict]:
    sql = "SELECT * FROM ck_operators"
    clauses: list[str] = []
    params: list[Any] = []
    if otype:
        clauses.append("type=?")
        params.append(otype)
    if status:
        clauses.append("status=?")
        params.append(status)
    if clauses:
        sql += " WHERE " + " AND ".join(clauses)
    sql += " ORDER BY type, created_at DESC"
    rows = conn.execute(sql, params).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        try:
            d["event_anchor_ids"] = json.loads(d["event_anchor_ids"] or "[]")
        except Exception:
            d["event_anchor_ids"] = []
        out.append(d)
    return out


def operator_counts(conn: sqlite3.Connection) -> dict[str, int]:
    rows = conn.execute(
        "SELECT status, COUNT(*) AS n FROM ck_operators GROUP BY status"
    ).fetchall()
    return {r["status"]: r["n"] for r in rows}


def count_by_type(conn: sqlite3.Connection) -> dict[str, int]:
    rows = conn.execute(
        "SELECT type, COUNT(*) AS n FROM ck_operators GROUP BY type"
    ).fetchall()
    return {r["type"]: r["n"] for r in rows}


def set_status(conn: sqlite3.Connection, oid: str, status: str) -> None:
    conn.execute(
        "UPDATE ck_operators SET status=?, updated_at=? WHERE id=?",
        (status, _now(), oid),
    )
    conn.commit()


# ── entries（表面内容：认知体系八类条目）────────────────────────────────
# D 事迹（做过的事）/ P 过程 / G 目标与结果 / T 思考 / C 认知 / E 经验 / X 坑 / Q 原话
PROFILE_CATEGORIES: dict[str, str] = {
    "D": "事迹", "P": "过程", "G": "目标", "T": "思考",
    "C": "认知", "E": "经验", "X": "坑", "Q": "原话",
}


def upsert_entries(conn: sqlite3.Connection, entries: list[dict]) -> list[str]:
    """批量写入表面条目；同 (category, title) 去重（内容取更长版本，保留最早编号）。

    条目是「他这个人」的表面沉淀（做过什么/怎么想/说过什么原话），
    与 ck_operators（内核算子）分表存放：前者可视化进个人画像，
    后者供编译内核。真源在本表，个人画像文件是投影。
    """
    ids: list[str] = []
    now = _now()
    for e in entries:
        cat = str(e.get("category") or "").strip().upper()
        title = str(e.get("title") or "").strip()
        content = str(e.get("content") or "").strip()
        if cat not in PROFILE_CATEGORIES or not title or not content:
            continue
        existing = conn.execute(
            "SELECT id, content, entry_no FROM ck_entries WHERE category=? AND title=?",
            (cat, title),
        ).fetchone()
        if existing:
            if len(content) > len(str(existing["content"] or "")):
                conn.execute(
                    "UPDATE ck_entries SET content=?, quote=?, date=?, tool=?, updated_at=? WHERE id=?",
                    (content, str(e.get("quote") or ""), str(e.get("date") or ""),
                     str(e.get("tool") or ""), now, str(existing["id"])),
                )
            ids.append(str(existing["id"]))
            continue
        row = conn.execute(
            "SELECT COALESCE(MAX(entry_no), 0) AS m FROM ck_entries WHERE category=?", (cat,)
        ).fetchone()
        entry_no = int(row["m"]) + 1
        eid = "en-" + uuid.uuid4().hex[:10]
        conn.execute(
            "INSERT INTO ck_entries (id,category,title,content,quote,date,tool,source_ref,entry_no,origin,created_at,updated_at) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            (eid, cat, title, content, str(e.get("quote") or ""), str(e.get("date") or ""),
             str(e.get("tool") or ""), str(e.get("source_ref") or ""), entry_no,
             str(e.get("origin") or "distill"), now, now),
        )
        ids.append(eid)
    conn.commit()
    return ids


def get_entries(conn: sqlite3.Connection, *, category: str | None = None) -> list[dict]:
    sql = "SELECT * FROM ck_entries"
    params: list[Any] = []
    if category:
        sql += " WHERE category=?"
        params.append(category)
    sql += " ORDER BY category, entry_no"
    return [dict(r) for r in conn.execute(sql, params).fetchall()]


def entry_counts(conn: sqlite3.Connection) -> dict[str, int]:
    rows = conn.execute(
        "SELECT category, COUNT(*) AS n FROM ck_entries GROUP BY category"
    ).fetchall()
    return {r["category"]: r["n"] for r in rows}


def entry_origin_counts(conn: sqlite3.Connection) -> dict[str, int]:
    """按落库来源统计：manual = 本人手写碎片；distill = 会话蒸馏沉淀。"""
    rows = conn.execute(
        "SELECT COALESCE(origin, 'distill') AS origin, COUNT(*) AS n"
        " FROM ck_entries GROUP BY origin"
    ).fetchall()
    return {r["origin"]: r["n"] for r in rows}


# ── kernel ────────────────────────────────────────────────────────────────
def set_kernel(conn: sqlite3.Connection, version: int, payload: dict) -> int:
    now = _now()
    cur = conn.execute(
        "INSERT INTO ck_kernel (version,payload,created_at) VALUES (?,?,?)",
        (version, json.dumps(payload, ensure_ascii=False), now),
    )
    conn.commit()
    return int(cur.lastrowid)


def get_kernel(conn: sqlite3.Connection) -> dict | None:
    row = conn.execute(
        "SELECT * FROM ck_kernel ORDER BY id DESC LIMIT 1"
    ).fetchone()
    if not row:
        return None
    d = dict(row)
    try:
        d["payload"] = json.loads(d["payload"] or "{}")
    except Exception:
        d["payload"] = {}
    return d


def _camel(s: str) -> str:
    parts = s.split("_")
    return parts[0] + "".join(p[:1].upper() + p[1:] for p in parts[1:])


def operators_camel(operators: list[dict]) -> list[dict]:
    return [{_camel(k): v for k, v in d.items()} for d in operators]


def kernel_payload_camel(payload: dict) -> dict:
    """把编译内核的 snake_case payload 投影成前端 `KernelPayload` 的驼峰契约。

    服务层/落盘文件保持 snake_case（与提示词输出、kernel.json 一致），
    API 边界统一转驼峰——与 `operators_camel` 同属一层适配，避免前端读到 undefined。
    """
    p = payload or {}
    vm = p.get("voice_model") or {}
    baseline = vm.get("measured_baseline") or {}
    measured = None
    if isinstance(baseline, dict) and baseline:
        measured = {
            "measuredBy": baseline.get("measuredBy"),
            "sourceFiles": baseline.get("sourceFiles"),
            "lenVar": baseline.get("lenVar"),
            "commaDensity": baseline.get("commaDensity"),
            "shortRatio": baseline.get("shortRatio"),
            "note": baseline.get("note"),
        }
    return {
        "systemInstruction": p.get("system_instruction", ""),
        "constraints": p.get("constraints") or [],
        "samples": [
            {
                "operatorType": s.get("operatorType", ""),
                "ruleApplied": s.get("ruleApplied", ""),
                "text": s.get("text", ""),
            }
            for s in (p.get("samples") or []) if isinstance(s, dict)
        ],
        "voiceModel": {
            "statisticalFingerprint": vm.get("statistical_fingerprint", ""),
            "signatureExpressions": vm.get("signature_expressions") or [],
            "forbiddenWords": vm.get("forbidden_words") or [],
            "measuredBaseline": measured,
        },
        "stanceIndex": [
            {"topic": s.get("topic", ""), "stance": s.get("stance", "")}
            for s in (p.get("stance_index") or []) if isinstance(s, dict)
        ],
        "tensionSet": p.get("tension_set") or [],
    }


__all__ = [
    "connect", "init_ck", "ensure", "upsert_event", "get_events",
    "event_id_by_description", "upsert_operators", "recompute_statuses",
    "get_operators", "operator_counts", "count_by_type", "set_status",
    "PROFILE_CATEGORIES", "upsert_entries", "get_entries", "entry_counts",
    "set_kernel", "get_kernel", "operators_camel", "kernel_payload_camel",
]
