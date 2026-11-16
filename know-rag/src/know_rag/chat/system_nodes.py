"""阶段 6：个人认知体系节点服务（生成 / 矛盾 / 合并 / 图谱）。

核心反编造闸门：候选节点的 ``evidenceCogIds`` 必须全部是本次真实查出的
cognition id；statement 里出现的每个阿拉伯数字都必须在所引用认知原文中
原样出现过，否则该候选被丢弃并记账，绝不流入界面。
"""
from __future__ import annotations

import json
import logging
import re
import uuid
from typing import Any, Callable

from know_rag.chat.engine import ChatEngine, ChatEngineError, ChatTurn
from know_rag.chat.prompts import (
    CONFLICT_SYSTEM, NODE_GENERATE_SYSTEM, NODE_TYPES,
    conflict_material, node_material,
)
from know_rag.config import Settings, get_settings

_log = logging.getLogger("know_rag.chat.system_nodes")

_NUMBER_RE = re.compile(r"\d+(?:\.\d+)?%?")
_ROLE_COLORS = {"support": "green", "refute": "red", "refine": "orange"}


def normalize_candidates(data: Any) -> list[dict] | None:
    """把真实模型常见的几种等价外层结构归一化成候选数组。

    本机 qwen2.5:7b 在 ``format=json`` 下即使被要求输出数组，也稳定只给
    单个候选对象（实测 3/3 次）。这里只做**外层包装**归一化，绝不改候选
    内容；内容合规仍由 validator 逐条严格校验，归一不了就走修复回路。
    """
    if isinstance(data, list):
        return [d for d in data if isinstance(d, dict)]
    if isinstance(data, dict):
        for key in ("candidates", "nodes", "items", "results", "data"):
            value = data.get(key)
            if isinstance(value, list):
                return [d for d in value if isinstance(d, dict)]
        if any(k in data for k in ("type", "title", "statement")):
            return [data]
    return None


def _now() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _camel(s: str) -> str:
    parts = s.split("_")
    return parts[0] + "".join(p[:1].upper() + p[1:] for p in parts[1:])


class SystemNodeService:
    def __init__(self, engine: ChatEngine, db_factory: Callable[[], Any], settings: Settings | None = None):
        self.engine = engine
        self._db = db_factory
        self.settings = settings or get_settings()

    @staticmethod
    def node_out(row, *, evidence_cog_ids: list[str] | None = None) -> dict:
        d = dict(row)
        out = {_camel(k): v for k, v in d.items()}
        out["confirmedAt"] = d.get("confirmed_at")
        out["parentNodeId"] = d.get("parent_node_id")
        out["vectorId"] = d.get("vector_id")
        if evidence_cog_ids is not None:
            out["evidenceCogIds"] = evidence_cog_ids
        return out

    def _cognitions(self, domain: str | None = None, cog_id: str | None = None) -> list[dict]:
        conn = self._db()
        try:
            if cog_id:
                rows = conn.execute("SELECT * FROM cognitions WHERE id=?", (cog_id,)).fetchall()
            elif domain:
                rows = conn.execute("SELECT * FROM cognitions WHERE domain=? ORDER BY created_at DESC", (domain,)).fetchall()
            else:
                rows = conn.execute("SELECT * FROM cognitions ORDER BY created_at DESC").fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    # ── 候选节点生成 ───────────────────────────────────────────────────
    @staticmethod
    def _fabricated_numbers(statement: str, evidence_texts: list[str]) -> list[str]:
        """真实反编造闸门：statement 中的数字必须能在引用原文里找到。"""
        corpus = "\n".join(evidence_texts)
        return [n for n in _NUMBER_RE.findall(statement or "") if n not in corpus]

    def generate(self, domain: str = "self") -> dict:
        cogs = self._cognitions(domain)
        if not cogs:
            # 真实为空就如实返回空，绝不生成「反编造优先」这类预置候选
            return {"items": [], "reason": "no_cognitions_in_domain", "domain": domain,
                    "generatedBy": "none", "scannedCognitions": 0}
        real_ids = {str(c["id"]) for c in cogs}
        by_id = {str(c["id"]): c for c in cogs}
        cap = int(self.settings.node_candidate_max)

        def validate(d: Any) -> str | None:
            items = normalize_candidates(d)
            if items is None:
                return "输出必须是候选数组（或单个候选对象、带 candidates 键的对象）"
            for i, item in enumerate(items):
                if not isinstance(item, dict):
                    return f"第 {i+1} 项不是对象"
                if str(item.get("type")) not in NODE_TYPES:
                    return f"第 {i+1} 项 type 不在 {list(NODE_TYPES)} 之内"
                if not str(item.get("title") or "").strip() or not str(item.get("statement") or "").strip():
                    return f"第 {i+1} 项 title/statement 不能为空"
                ids = item.get("evidenceCogIds")
                if not isinstance(ids, list) or not ids:
                    return f"第 {i+1} 项 evidenceCogIds 至少要有一个真实 id"
                bad = [x for x in ids if str(x) not in real_ids]
                if bad:
                    return f"第 {i+1} 项 evidenceCogIds 含不存在的 id：{bad}，只可用材料中列出的 id"
            return None

        data, comp = self.engine.complete_json(
            [ChatTurn("system", NODE_GENERATE_SYSTEM),
             ChatTurn("user", node_material(cogs) + f"\n最多生成 {cap} 个候选；材料不足就少给。")],
            validator=validate,
        )
        candidates = normalize_candidates(data) or []

        accepted: list[dict] = []
        rejected: list[dict] = []
        conn = self._db()
        try:
            for item in candidates[:cap]:
                ids = [str(x) for x in item.get("evidenceCogIds", []) if str(x) in real_ids]
                if not ids:
                    rejected.append({"title": item.get("title"), "reason": "no_real_evidence_ids"})
                    continue
                evidence_texts = [str(by_id[i].get("content") or "") for i in ids]
                bad_numbers = self._fabricated_numbers(str(item.get("statement") or ""), evidence_texts)
                if bad_numbers:
                    rejected.append({"title": item.get("title"), "reason": "fabricated_numbers",
                                     "numbers": bad_numbers})
                    _log.warning("node.reject_fabricated_numbers title=%s numbers=%s",
                                 item.get("title"), bad_numbers)
                    continue
                try:
                    confidence = max(0.0, min(1.0, float(item.get("confidence", 0.5))))
                except (TypeError, ValueError):
                    confidence = 0.5
                nid = "node-" + uuid.uuid4().hex[:10]
                now = _now()
                conn.execute(
                    "INSERT INTO system_nodes (id,type,title,domain,statement,rationale,confidence,"
                    "confirmed_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (nid, item["type"], str(item["title"]).strip(), domain,
                     str(item["statement"]).strip(), str(item.get("rationale") or "").strip(),
                     confidence, None, now, now),
                )
                for cid in ids:
                    conn.execute(
                        "INSERT INTO system_node_evidence (id,node_id,cog_id,role,note,created_at) "
                        "VALUES (?,?,?,?,?,?)",
                        ("ev-" + uuid.uuid4().hex[:10], nid, cid, "support",
                         str(item.get("rationale") or "").strip()[:200], now),
                    )
                row = conn.execute("SELECT * FROM system_nodes WHERE id=?", (nid,)).fetchone()
                accepted.append(self.node_out(row, evidence_cog_ids=ids))
            conn.commit()
        finally:
            conn.close()
        return {
            "items": accepted, "domain": domain,
            "scannedCognitions": len(cogs), "candidateLimit": cap,
            "rejected": rejected, "generatedBy": "ollama-chat",
            "model": comp.model, "measured": comp.measured,
            "repairCount": comp.repair_count,
        }

    # ── 演化矛盾检测 ───────────────────────────────────────────────────
    def conflicts(self, domain: str = "self", cog_id: str | None = None) -> dict:
        conn = self._db()
        try:
            if domain:
                nodes = [dict(r) for r in conn.execute(
                    "SELECT * FROM system_nodes WHERE domain=? ORDER BY created_at DESC", (domain,)).fetchall()]
            else:
                nodes = [dict(r) for r in conn.execute(
                    "SELECT * FROM system_nodes ORDER BY created_at DESC").fetchall()]
        finally:
            conn.close()
        cogs = self._cognitions(domain, cog_id)
        pairs = [(n, c) for n in nodes for c in cogs]
        cap = int(self.settings.conflict_pair_max)
        truncated = len(pairs) > cap
        pairs = pairs[:cap]
        found: list[dict] = []
        judged = 0

        def validate(d: Any) -> str | None:
            if not isinstance(d, dict) or not isinstance(d.get("isConflict"), bool):
                return "输出必须是含布尔 isConflict 的 JSON 对象"
            return None

        for node, cog in pairs:
            data, _ = self.engine.complete_json(
                [ChatTurn("system", CONFLICT_SYSTEM),
                 ChatTurn("user", conflict_material(node, cog))],
                validator=validate,
            )
            judged += 1
            if data.get("isConflict"):
                found.append({
                    "nodeId": node["id"], "cogId": cog["id"],
                    "conflict": str(data.get("conflict") or "").strip(),
                    "suggestedBoundary": str(data.get("suggestedBoundary") or "").strip(),
                })
        return {"items": found, "pairsJudged": judged, "domain": domain,
                "cogId": cog_id, "truncatedByLimit": truncated,
                "generatedBy": "ollama-chat" if pairs else "none"}

    # ── 合并（真实落库 + 证据/链接迁移）────────────────────────────────
    def merge(self, payload: dict) -> dict:
        ids = [str(x) for x in (payload.get("ids") or []) if x]
        if len(ids) < 2:
            raise ChatEngineError("SNP001", "合并至少需要 2 个真实节点 id")
        title = str(payload.get("title") or "").strip()
        statement = str(payload.get("statement") or "").strip()
        if not title or not statement:
            raise ChatEngineError("SNP002", "title 与 statement 不能为空")
        conn = self._db()
        try:
            placeholders = ",".join("?" for _ in ids)
            rows = conn.execute(
                f"SELECT * FROM system_nodes WHERE id IN ({placeholders})", ids
            ).fetchall()
            if len(rows) != len(ids):
                missing = sorted(set(ids) - {str(r["id"]) for r in rows})
                raise ChatEngineError("SNF404", f"以下节点不存在：{missing}")
            old = [dict(r) for r in rows]
            evidence = [dict(r) for r in conn.execute(
                f"SELECT * FROM system_node_evidence WHERE node_id IN ({placeholders})", ids
            ).fetchall()]
            cog_ids = list(dict.fromkeys(str(e["cog_id"]) for e in evidence))
            nid = "node-" + uuid.uuid4().hex[:10]
            now = _now()
            domain = str(payload.get("domain") or old[0].get("domain") or "self")
            ntype = str(payload.get("type") or old[0].get("type") or "principle")
            rationale = str(payload.get("rationale") or "").strip()
            conn.execute(
                "INSERT INTO system_nodes (id,type,title,domain,statement,rationale,confidence,"
                "confirmed_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                (nid, ntype, title, domain, statement, rationale,
                 max([float(r.get("confidence") or 0.5) for r in old]), None, now, now),
            )
            # 证据去重迁移（真实 cogId，不新建）
            conn.execute(
                f"DELETE FROM system_node_evidence WHERE node_id IN ({placeholders})", ids
            )
            for cid in cog_ids:
                conn.execute(
                    "INSERT INTO system_node_evidence (id,node_id,cog_id,role,note,created_at) "
                    "VALUES (?,?,?,?,?,?)",
                    ("ev-" + uuid.uuid4().hex[:10], nid, cid, "support", rationale[:200], now),
                )
            # 链接改指新节点，并去掉指向已删除节点的自环/悬空边
            for r in conn.execute("SELECT * FROM system_node_links").fetchall():
                d = dict(r)
                parent = nid if d["parent_id"] in ids else d["parent_id"]
                child = nid if d["child_id"] in ids else d["child_id"]
                if parent == child or parent in ids or child in ids:
                    conn.execute("DELETE FROM system_node_links WHERE id=?", (d["id"],))
                elif parent != d["parent_id"] or child != d["child_id"]:
                    conn.execute(
                        "UPDATE system_node_links SET parent_id=?, child_id=? WHERE id=?",
                        (parent, child, d["id"]),
                    )
            conn.execute(f"DELETE FROM system_nodes WHERE id IN ({placeholders})", ids)
            conn.commit()
            row = conn.execute("SELECT * FROM system_nodes WHERE id=?", (nid,)).fetchone()
            out = self.node_out(row, evidence_cog_ids=cog_ids)
        finally:
            conn.close()
        out["mergedFrom"] = ids
        return out

    def confirm(self, node_id: str) -> dict:
        conn = self._db()
        try:
            row = conn.execute("SELECT * FROM system_nodes WHERE id=?", (node_id,)).fetchone()
            if not row:
                raise ChatEngineError("SNF404", f"节点不存在：{node_id}")
            conn.execute("UPDATE system_nodes SET confirmed_at=?, updated_at=? WHERE id=?",
                         (_now(), _now(), node_id))
            conn.commit()
            row = conn.execute("SELECT * FROM system_nodes WHERE id=?", (node_id,)).fetchone()
            return self.node_out(row)
        finally:
            conn.close()

    # ── 真实体系图谱 ───────────────────────────────────────────────────
    def graph(self, domain: str | None = None) -> dict:
        conn = self._db()
        try:
            if domain:
                node_rows = [dict(r) for r in conn.execute(
                    "SELECT * FROM system_nodes WHERE domain=?", (domain,)).fetchall()]
            else:
                node_rows = [dict(r) for r in conn.execute("SELECT * FROM system_nodes").fetchall()]
            node_ids = {str(r["id"]) for r in node_rows}
            ev_rows = [dict(r) for r in conn.execute("SELECT * FROM system_node_evidence").fetchall()
                       if str(r["node_id"]) in node_ids]
            link_rows = [dict(r) for r in conn.execute("SELECT * FROM system_node_links").fetchall()]
            cog_ids = {str(r["cog_id"]) for r in ev_rows}
            cog_rows = {}
            if cog_ids:
                ph = ",".join("?" for _ in cog_ids)
                cog_rows = {str(r["id"]): dict(r) for r in conn.execute(
                    f"SELECT * FROM cognitions WHERE id IN ({ph})", list(cog_ids)).fetchall()}
        finally:
            conn.close()

        nodes = [{
            "id": str(r["id"]), "type": r["type"], "title": r["title"],
            "domain": r["domain"], "confirmed": bool(r["confirmed_at"]),
        } for r in node_rows]
        for cid, r in cog_rows.items():
            nodes.append({
                "id": cid, "type": "cognition", "title": (r.get("content") or "")[:40],
                "domain": r.get("domain") or "self", "confirmed": bool(r.get("confirmed_at")),
            })
        edges = []
        for e in ev_rows:
            role = str(e["role"])
            edges.append({
                "id": str(e["id"]), "source": str(e["cog_id"]), "target": str(e["node_id"]),
                "kind": "evidence", "relation": role,
                "color": _ROLE_COLORS.get(role, "gray"),
            })
        present = {n["id"] for n in nodes}
        for l in link_rows:
            if l["parent_id"] in present and l["child_id"] in present:
                edges.append({
                    "id": str(l["id"]), "source": str(l["parent_id"]),
                    "target": str(l["child_id"]), "kind": "link",
                    "relation": str(l["relation"]), "color": "gray",
                })
        return {"nodes": nodes, "edges": edges,
                "meta": {"totalNodes": len(nodes), "totalEdges": len(edges),
                         "source": "system_nodes+system_node_evidence+system_node_links"}}


__all__ = ["SystemNodeService"]
