"""图谱持久化服务：边的仓储、读取、批量编辑与导出。

对应归档设计 ``graph/repositories/GraphEdgeRepository.ts`` +
``graph/services/GraphService.ts``。与前端 ``src/client/shared/api/graph.ts``
的契约同时兼容：``PATCH`` 既接受 ``{edges:[...]}``（桌面端）也接受
``{operations:[{op:add|delete|update,...}]}``（归档 TS 设计）。

所有边都是**真实落库**的记录；图谱读取只从 graph_edges / graph_edge_overrides
取数，不在读取时临时「算」出假装是 AI 判定的关系。
"""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone
from typing import Any, Callable

from know_rag.graph.enums import directed_for, is_valid_relation_type
from know_rag.graph.serializer import serialize

_log = logging.getLogger("know_rag.graph.service")

GRAPH_NODE_LIMIT = 2000


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class GraphOpError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


class GraphEdgeRepository:
    """真实 SQLite 仓储。``connect`` 由上层注入，``lock`` 与 v1 的 _DB_LOCK 共用。"""

    EDGE_COLUMNS = (
        "kb_id,edge_id,source_id,target_id,relation_type,relation_desc,confidence,"
        "origin,is_directed,source_task_id,created_at,updated_at"
    )

    def __init__(self, connect: Callable[[], Any], lock: Any,
                 doc_exists: Callable[[str], bool] | None = None):
        self._connect = connect
        self._lock = lock
        self._doc_exists = doc_exists

    @staticmethod
    def _to_dto(row: Any, *, origin_default: str = "ai") -> dict:
        d = dict(row)
        conf = d.get("confidence")
        directed = d.get("is_directed")
        return {
            "id": d.get("edge_id") or d.get("id"),
            "source": d.get("source_id") or d.get("source"),
            "target": d.get("target_id") or d.get("target"),
            "relationType": d.get("relation_type") or d.get("relationType") or "related",
            "relationDesc": d.get("relation_desc") or d.get("relationDesc") or "",
            "confidence": round(float(conf if conf is not None else 0.0), 4),
            "origin": d.get("origin") or origin_default,
            "isDirected": bool(1 if directed is None else directed),
            "sourceTaskId": d.get("source_task_id"),
            "createdAt": d.get("created_at") or "",
        }

    def read_all(self, kb_id: int) -> tuple[list[dict], list[dict], set[str]]:
        """一次加锁读全量：返回 (持久边, 手工追加边, 被标记删除的边 id 集合)。"""
        with self._lock:
            conn = self._connect()
            try:
                rows = conn.execute(
                    f"SELECT {self.EDGE_COLUMNS} FROM graph_edges WHERE kb_id=? "
                    "ORDER BY created_at, edge_id", (kb_id,),
                ).fetchall()
                ov = conn.execute(
                    "SELECT id,source_id,target_id,relation_type,relation_desc,confidence,"
                    "deleted,created_at FROM graph_edge_overrides WHERE kb_id=?", (kb_id,),
                ).fetchall()
            finally:
                conn.close()
        edges = [self._to_dto(r) for r in rows]
        added: list[dict] = []
        deleted: set[str] = set()
        for r in ov:
            d = dict(r)
            if int(d.get("deleted") or 0) == 1:
                deleted.add(str(d.get("source_id") or ""))
                continue
            dto = {
                "id": d.get("id"),
                "source": d.get("source_id"),
                "target": d.get("target_id"),
                "relationType": d.get("relation_type") or "related",
                "relationDesc": d.get("relation_desc") or "",
                "confidence": round(float(d.get("confidence") or 0.5), 4),
                "origin": "manual",
                "isDirected": directed_for(d.get("relation_type") or "related"),
                "sourceTaskId": None,
                "createdAt": d.get("created_at") or "",
            }
            added.append(dto)
        return edges, added, deleted

    def upsert_ai_edge(self, kb_id: int, row: dict) -> bool:
        """写入一条 AI 判定边。同三元组已存在则跳过（返回 False），不伪造新增数。"""
        with self._lock:
            conn = self._connect()
            try:
                hit = conn.execute(
                    "SELECT 1 FROM graph_edges WHERE kb_id=? AND source_id=? "
                    "AND target_id=? AND relation_type=? LIMIT 1",
                    (kb_id, row["source_id"], row["target_id"], row["relation_type"]),
                ).fetchone()
                if hit:
                    return False
                now = _now()
                conn.execute(
                    f"INSERT INTO graph_edges ({self.EDGE_COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                    (kb_id, row["edge_id"], row["source_id"], row["target_id"],
                     row["relation_type"], row["relation_desc"], row["confidence"],
                     row.get("origin", "ai"), int(row.get("is_directed", 1)),
                     row.get("source_task_id"), now, now),
                )
                conn.commit()
                return True
            finally:
                conn.close()

    def delete_by_kb(self, kb_id: int) -> int:
        with self._lock:
            conn = self._connect()
            try:
                n = conn.execute("DELETE FROM graph_edges WHERE kb_id=?", (kb_id,)).rowcount
                conn.commit()
                return max(0, n)
            finally:
                conn.close()

    def find(self, kb_id: int, edge_id: str) -> dict | None:
        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    "SELECT edge_id,source_id,target_id,relation_type,relation_desc,"
                    "confidence,origin,is_directed,source_task_id,created_at "
                    "FROM graph_edges WHERE kb_id=? AND edge_id=?", (kb_id, edge_id),
                ).fetchone()
                if row:
                    return {**dict(row), "_table": "graph_edges"}
                ov = conn.execute(
                    "SELECT id,source_id,target_id,relation_type,relation_desc,confidence "
                    "FROM graph_edge_overrides WHERE kb_id=? AND id=? AND deleted=0",
                    (kb_id, edge_id),
                ).fetchone()
                return {**dict(ov), "_table": "graph_edge_overrides"} if ov else None
            finally:
                conn.close()

    def delete(self, kb_id: int, edge_id: str) -> bool:
        with self._lock:
            conn = self._connect()
            try:
                n = conn.execute(
                    "DELETE FROM graph_edges WHERE kb_id=? AND edge_id=?", (kb_id, edge_id)
                ).rowcount
                if n <= 0:
                    n = conn.execute(
                        "DELETE FROM graph_edge_overrides WHERE kb_id=? AND id=? AND deleted=0",
                        (kb_id, edge_id),
                    ).rowcount
                conn.commit()
                return n > 0
            finally:
                conn.close()

    def apply_operations(self, kb_id: int, operations: list[dict]) -> dict:
        """事务性批量增删改。单条失败收集进 errors，不影响同批其他操作（对齐 TS 行为）。"""
        result: dict = {"added": 0, "deleted": 0, "updated": 0,
                        "errors": [], "saved": 0, "ids": []}
        if not operations:
            result["errors"].append({"op": "none", "code": "GRP005",
                                    "message": "更新内容为空，请提供至少一条变更"})
            return result
        with self._lock:
            conn = self._connect()
            try:
                for i, op in enumerate(operations):
                    try:
                        self._apply_one(conn, kb_id, op, result)
                    except GraphOpError as exc:
                        result["errors"].append({"op": op.get("op", "add"), "index": i,
                                                "code": exc.code, "message": exc.message})
                    except Exception as exc:  # 单条异常不能吞掉整批事务
                        _log.exception("graph.op_failed kb=%s op=%s", kb_id, op)
                        result["errors"].append({"op": op.get("op", "add"), "index": i,
                                                "code": "GRF001", "message": str(exc)})
                conn.commit()
            finally:
                conn.close()
        result["saved"] = result["added"]
        return result

    def _apply_one(self, conn: Any, kb_id: int, op: dict, result: dict) -> None:
        action = str(op.get("op", "add")).lower()
        now = _now()
        if action == "delete":
            eid = str(op.get("edgeId") or op.get("edge_id") or "")
            if not eid:
                raise GraphOpError("GRP001", "删除操作缺少 edgeId")
            n = conn.execute("DELETE FROM graph_edges WHERE kb_id=? AND edge_id=?",
                             (kb_id, eid)).rowcount
            if n <= 0:
                n = conn.execute(
                    "DELETE FROM graph_edge_overrides WHERE kb_id=? AND id=? AND deleted=0",
                    (kb_id, eid)).rowcount
            if n <= 0:
                raise GraphOpError("GRB405", "连线的源或目标文档不存在，可能已被删除")
            result["deleted"] += 1
            return
        if action == "update":
            eid = str(op.get("edgeId") or op.get("edge_id") or "")
            row = conn.execute(
                "SELECT edge_id FROM graph_edges WHERE kb_id=? AND edge_id=?", (kb_id, eid)
            ).fetchone()
            if not row:
                raise GraphOpError("GRB405", "连线不存在或已被删除")
            fields: dict[str, Any] = {}
            if "relationType" in op and op["relationType"] is not None:
                rtype = str(op["relationType"])
                if not is_valid_relation_type(rtype):
                    raise GraphOpError("GRB005", "关系类型不合法，请检查后重试")
                fields["relation_type"] = rtype
                fields["is_directed"] = 1 if directed_for(rtype) else 0
            if op.get("relationDesc") is not None:
                desc = str(op["relationDesc"])
                if len(desc) > 200:
                    raise GraphOpError("GRP001", "关系描述最长 200 字")
                fields["relation_desc"] = desc
            if op.get("confidence") is not None:
                conf = float(op["confidence"])
                if not 0.0 <= conf <= 1.0:
                    raise GraphOpError("GRP003", "置信度需在 0~1 之间")
                fields["confidence"] = conf
            if not fields:
                raise GraphOpError("GRP005", "更新内容为空，请提供至少一条变更")
            fields["updated_at"] = now
            sets = ",".join(f"{k}=?" for k in fields)
            conn.execute(f"UPDATE graph_edges SET {sets} WHERE kb_id=? AND edge_id=?",
                         (*fields.values(), kb_id, eid))
            result["updated"] += 1
            return
        if action != "add":
            raise GraphOpError("GRP001", f"未知操作类型：{action}")

        source = str(op.get("source") or op.get("sourceDocId") or "")
        target = str(op.get("target") or op.get("targetDocId") or "")
        if not source or not target:
            raise GraphOpError("GRP001", "连线缺少源或目标文档")
        if source == target:
            raise GraphOpError("GRP002", "图谱连线不能指向文档自身")
        if self._doc_exists is not None:
            if not self._doc_exists(source) or not self._doc_exists(target):
                raise GraphOpError("GRB405", "连线的源或目标文档不存在，可能已被删除")
        rtype = str(op.get("relationType") or "related")
        if not is_valid_relation_type(rtype):
            raise GraphOpError("GRB005", "关系类型不合法，请检查后重试")
        try:
            conf = float(op.get("confidence", 1.0))
        except (TypeError, ValueError) as exc:
            raise GraphOpError("GRP003", "置信度需为数字") from exc
        if not 0.0 <= conf <= 1.0:
            raise GraphOpError("GRP003", "置信度需在 0~1 之间")
        desc = str(op.get("relationDesc") or "")
        if len(desc) > 200:
            raise GraphOpError("GRP001", "关系描述最长 200 字")
        hit = conn.execute(
            "SELECT 1 FROM graph_edges WHERE kb_id=? AND source_id=? AND target_id=? "
            "AND relation_type=? LIMIT 1", (kb_id, source, target, rtype),
        ).fetchone()
        if hit:
            raise GraphOpError("GRB006", "该连线已存在，请勿重复添加")
        eid = "manual-" + uuid.uuid4().hex[:12]
        conn.execute(
            f"INSERT INTO graph_edges ({self.EDGE_COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            (kb_id, eid, source, target, rtype, desc, conf,
             str(op.get("origin") or "manual"),
             1 if directed_for(rtype) else 0, None, now, now),
        )
        result["added"] += 1
        result["ids"].append(eid)


def normalize_operations(body: dict) -> list[dict]:
    """把两种契约归一成内部 op 列表。桌面端 ``{edges:[...]}`` 视为全量 add。"""
    if not isinstance(body, dict):
        return []
    ops = body.get("operations")
    if isinstance(ops, list):
        return [dict(o) for o in ops if isinstance(o, dict)]
    edges = body.get("edges")
    if isinstance(edges, list):
        return [{"op": "add", **e} for e in edges if isinstance(e, dict)]
    return []


class GraphService:
    def __init__(self, repo: GraphEdgeRepository):
        self.repo = repo

    def get_graph_data(
        self, kb_id: int, docs: list[dict], min_confidence: float = 0.0,
        snapshot_edges: list[dict] | None = None,
    ) -> dict:
        persisted, manual_added, deleted_ids = self.repo.read_all(kb_id)
        raw = [e for e in persisted if e["id"] not in deleted_ids] + [
            e for e in manual_added if e["id"] not in deleted_ids
        ]
        raw = [e for e in raw
               if e.get("source") and e.get("target") and e["source"] != e["target"]
               and float(e.get("confidence") or 0) >= min_confidence]

        edge_source = "persisted"
        note = ""
        degraded = False
        if not raw and snapshot_edges:
            # 尚未跑过 AI 关系抽取时给真实算法快照（markdown 链接 + 同目录共现），
            # 并**明确标注**这不是 AI 判定的 8 类关系，绝不冒充。
            raw = [e for e in snapshot_edges
                   if e.get("source") and e.get("target") and e["source"] != e["target"]]
            edge_source = "snapshot"
            degraded = True
            note = "尚未运行 AI 关系抽取；当前边为真实文档链接与同目录共现快照，不是 AI 判定的 8 类语义关系"

        all_nodes = [{"id": str(d["id"]), "label": str(d.get("label") or d["id"]),
                      "degree": 0} for d in docs]
        by_id = {n["id"]: n for n in all_nodes}
        degree: dict[str, int] = {}
        for e in raw:
            degree[e["source"]] = degree.get(e["source"], 0) + 1
            degree[e["target"]] = degree.get(e["target"], 0) + 1
        for nid, n in by_id.items():
            n["degree"] = degree.get(nid, 0)

        truncated = len(all_nodes) > GRAPH_NODE_LIMIT
        if truncated:
            kept = sorted(all_nodes, key=lambda n: (-n["degree"], n["id"]))[:GRAPH_NODE_LIMIT]
            keep_ids = {n["id"] for n in kept}
            all_nodes = kept
            raw = [e for e in raw if e["source"] in keep_ids and e["target"] in keep_ids]

        return {
            "nodes": all_nodes,
            "edges": raw,
            "meta": {
                "truncated": truncated,
                "totalNodes": len(docs),
                "totalEdges": max(0, len(persisted) + len(manual_added) - len(deleted_ids)),
                "generatedAt": _now(),
                "edgeSource": edge_source,
                "aiRelations": sum(1 for e in raw if e.get("origin") == "ai"
                                   and edge_source == "persisted"),
                "degraded": degraded,
                "note": note,
            },
        }

    def update_edges(self, kb_id: int, body: dict) -> dict:
        return self.repo.apply_operations(kb_id, normalize_operations(body))

    def delete_edge(self, kb_id: int, edge_id: str) -> dict:
        deleted = self.repo.delete(kb_id, edge_id)
        if not deleted:
            return {"deleted": False, "id": edge_id,
                    "code": "GRB405", "message": "连线不存在或已被删除"}
        return {"deleted": True, "id": edge_id}

    def export(self, kb_id: int, fmt: str, data: dict) -> tuple[str, str, str]:
        return serialize(data, fmt, title=f"KB {kb_id}")


__all__ = ["GraphEdgeRepository", "GraphService", "GraphOpError",
           "normalize_operations", "GRAPH_NODE_LIMIT"]
