"""阶段 6：真实多轮会话存储。

职责：把「历史真的进入模型上下文」这件事做成可查证的事实，而不是口号。
- 历史从 ``chat_messages`` 逐条读出，按原始顺序送进 Ollama messages 数组；
- 每轮的引用与真实 token usage 一起落库，历史回放不再丢失来源；
- 清空会话按 sessionId 精确删除，先删消息再删会话，返回真实删除计数。
"""
from __future__ import annotations

import json
import logging
import uuid
from typing import Any, Callable

from know_rag.chat.engine import ChatTurn
from know_rag.config import Settings, get_settings

_log = logging.getLogger("know_rag.chat.session")


def _now() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class ChatSessionStore:
    def __init__(self, db_factory: Callable[[], Any], settings: Settings | None = None):
        self._db = db_factory
        self.settings = settings or get_settings()

    # ── 读：真实历史 ─────────────────────────────────────────────────────
    def history(self, session_id: str) -> list[dict]:
        conn = self._db()
        try:
            rows = conn.execute(
                "SELECT id, role, content, created_at FROM chat_messages "
                "WHERE session_id=? ORDER BY created_at, rowid",
                (session_id,),
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def build_messages(
        self,
        session_id: str,
        *,
        system: str,
        current_user: str,
    ) -> tuple[list[ChatTurn], dict]:
        """构造真实多轮 messages。

        历史按「整轮」从新到旧裁剪：字符数是 token 数的数学安全上界，
        预算取 ``config.ctx_history``；被裁掉的历史如实记在 meta 里。
        """
        rows = self.history(session_id) if session_id else []
        usable = [r for r in rows if r["role"] in ("user", "assistant") and r["content"]]
        budget = int(self.settings.ctx_history)
        max_turns = int(self.settings.chat_history_max_turns)

        kept: list[dict] = []
        used = 0
        # 从最新往回，成对保留（一轮 = user + assistant）
        pairs: list[list[dict]] = []
        current: list[dict] = []
        for r in reversed(usable):
            current.insert(0, r)
            if r["role"] == "user":
                pairs.append(current)
                current = []
        if current:  # 末尾没有 user 的孤立 assistant，也如实带上
            pairs.append(current)

        truncated_turns = 0
        for pair in reversed(pairs):  # 先拿最新的
            cost = sum(len(x["content"]) for x in pair)
            if (used + cost > budget) or len(kept) // 2 >= max_turns:
                truncated_turns += 1
                continue
            kept.extend(pair)
            used += cost

        msgs = [ChatTurn("system", system)]
        for r in kept:
            msgs.append(ChatTurn(r["role"], r["content"]))
        msgs.append(ChatTurn("user", current_user))
        meta = {
            "historyTurns": len(kept) // 2,
            "historyMessages": len(kept),
            "historyCharsUpperBound": used,
            "historyBudgetTokens": budget,
            "historyMaxTurns": max_turns,
            "historyTruncatedTurns": truncated_turns,
            "historySource": "chat_messages",
        }
        return msgs, meta

    # ── 写：一问一答 + 引用 + 真实 usage ────────────────────────────────
    def append_turn(
        self,
        kb_id: int,
        session_id: str,
        question: str,
        answer: str,
        *,
        citations: list[dict] | None = None,
        usage: dict | None = None,
    ) -> dict:
        if not session_id:
            return {"persisted": False, "reason": "no sessionId"}
        conn = self._db()
        now = _now()
        try:
            exists = conn.execute(
                "SELECT id, message_count FROM chat_sessions WHERE id=?", (session_id,)
            ).fetchone()
            if not exists:
                # 会话未预创建也真实落库，不假装历史存在
                title = question[: int(self.settings.chat_title_max_chars)]
                conn.execute(
                    "INSERT INTO chat_sessions (id,kb_id,title,message_count,created_at,updated_at) "
                    "VALUES (?,?,?,0,?,?)",
                    (session_id, kb_id, title, now, now),
                )
                count = 0
            else:
                count = int(exists["message_count"] or 0)
                title = None
            user_id = "msg-" + uuid.uuid4().hex[:12]
            assistant_id = "msg-" + uuid.uuid4().hex[:12]
            conn.execute(
                "INSERT INTO chat_messages (id,session_id,role,content,citations,token_usage,created_at) "
                "VALUES (?,?,?,?,?,?,?)",
                (user_id, session_id, "user", question, None, None, now),
            )
            conn.execute(
                "INSERT INTO chat_messages (id,session_id,role,content,citations,token_usage,created_at) "
                "VALUES (?,?,?,?,?,?,?)",
                (assistant_id, session_id, "assistant", answer,
                 json.dumps(citations or [], ensure_ascii=False),
                 json.dumps(usage or {}, ensure_ascii=False), now),
            )
            if title is not None:
                conn.execute(
                    "UPDATE chat_sessions SET title=?, message_count=?, updated_at=? WHERE id=?",
                    (title, count + 2, now, session_id),
                )
            else:
                conn.execute(
                    "UPDATE chat_sessions SET message_count=?, updated_at=? WHERE id=?",
                    (count + 2, now, session_id),
                )
            conn.commit()
            return {"persisted": True, "userMessageId": user_id, "assistantMessageId": assistant_id,
                    "messageCount": count + 2}
        finally:
            conn.close()

    def messages_out(self, session_id: str) -> list[dict]:
        """GET /messages 的真实输出：字段名对齐前端 toChatMessage（citations / tokenUsage）。"""
        conn = self._db()
        try:
            rows = conn.execute(
                "SELECT * FROM chat_messages WHERE session_id=? ORDER BY created_at, rowid",
                (session_id,),
            ).fetchall()
        finally:
            conn.close()
        out = []
        for r in rows:
            d = dict(r)
            try:
                citations = json.loads(d.get("citations") or "[]")
            except (TypeError, ValueError):
                citations = []
            try:
                usage = json.loads(d.get("token_usage") or "{}") or None
            except (TypeError, ValueError):
                usage = None
            out.append({
                "id": d["id"],
                "sessionId": d["session_id"],
                "role": d["role"],
                "content": d["content"],
                "createdAt": d["created_at"],
                "citations": citations,
                "tokenUsage": usage,
                # 兼容旧字段名，避免任何旧前端读取时拿到 undefined
                "sources": [{"docId": c.get("docId", ""), "relPath": c.get("relPath", ""),
                             "chunk": c.get("text", ""), "score": c.get("score", 0)}
                            for c in citations],
                "usage": usage,
            })
        return out

    # ── 清空：精确 + 真实计数 ───────────────────────────────────────────
    def clear(self, kb_id: int, session_id: str | None = None) -> dict:
        conn = self._db()
        try:
            if session_id:
                row = conn.execute(
                    "SELECT id FROM chat_sessions WHERE id=? AND kb_id=?", (session_id, kb_id)
                ).fetchone()
                if not row:
                    return {"deleted": 0, "messagesDeleted": 0, "sessionId": session_id,
                            "reason": "session not found"}
                msg_n = conn.execute(
                    "SELECT COUNT(*) FROM chat_messages WHERE session_id=?", (session_id,)
                ).fetchone()[0]
                conn.execute("DELETE FROM chat_messages WHERE session_id=?", (session_id,))
                conn.execute("DELETE FROM chat_sessions WHERE id=? AND kb_id=?", (session_id, kb_id))
                deleted = 1
            else:
                msg_n = conn.execute(
                    "SELECT COUNT(*) FROM chat_messages WHERE session_id IN "
                    "(SELECT id FROM chat_sessions WHERE kb_id=?)", (kb_id,)
                ).fetchone()[0]
                deleted = conn.execute(
                    "SELECT COUNT(*) FROM chat_sessions WHERE kb_id=?", (kb_id,)
                ).fetchone()[0]
                conn.execute(
                    "DELETE FROM chat_messages WHERE session_id IN "
                    "(SELECT id FROM chat_sessions WHERE kb_id=?)", (kb_id,)
                )
                conn.execute("DELETE FROM chat_sessions WHERE kb_id=?", (kb_id,))
            conn.commit()
            return {"deleted": deleted, "messagesDeleted": int(msg_n),
                    "sessionId": session_id}
        finally:
            conn.close()


__all__ = ["ChatSessionStore"]
