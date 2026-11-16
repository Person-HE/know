"""阶段 6：个人认知服务（capture / refine / follow-up / draft / 统计）。

全部输出来自「真实落库的认知原文 + 历史追问」经本地 LLM 编排，LLM 不可用
或输出越界时如实抛错，绝不返回预置问题、预置分类或空草稿假装成功。
统计类接口（cluster / coverage / topics）直接查真实 SQLite，不填默认值。
"""
from __future__ import annotations

import json
import logging
import uuid
from collections import Counter
from typing import Any, Callable

from know_rag.chat.engine import ChatEngine, ChatEngineError, ChatTurn
from know_rag.chat.prompts import (
    CAPTURE_SYSTEM, CATEGORIES, DOMAINS, DRAFT_SYSTEM, GOALS, REFINE_SYSTEM,
    cognition_material,
)
from know_rag.config import Settings, get_settings

_log = logging.getLogger("know_rag.chat.cognition")


def _now() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _camel(s: str) -> str:
    parts = s.split("_")
    return parts[0] + "".join(p[:1].upper() + p[1:] for p in parts[1:])


class CognitionService:
    def __init__(self, engine: ChatEngine, db_factory: Callable[[], Any], settings: Settings | None = None):
        self.engine = engine
        self._db = db_factory
        self.settings = settings or get_settings()

    # ── 行 → 前端契约 ──────────────────────────────────────────────────
    @staticmethod
    def cog_out(row) -> dict:
        d = dict(row)
        out = {_camel(k): v for k, v in d.items()}
        try:
            out["aiExtra"] = json.loads(d.get("ai_extra") or "{}") or {}
        except (TypeError, ValueError):
            out["aiExtra"] = {}
        try:
            out["followUpTranscript"] = json.loads(d.get("follow_up_transcript") or "[]") or []
        except (TypeError, ValueError):
            out["followUpTranscript"] = []
        out["followUpRounds"] = int(d.get("follow_up_rounds") or 0)
        out["vectorId"] = d.get("vector_id")
        out["confirmedAt"] = d.get("confirmed_at")
        out["topicId"] = d.get("topic_id")
        return out

    def _cog(self, cog_id: str) -> dict:
        conn = self._db()
        try:
            row = conn.execute("SELECT * FROM cognitions WHERE id=?", (cog_id,)).fetchone()
        finally:
            conn.close()
        if not row:
            raise ChatEngineError("CGF404", f"认知条目不存在：{cog_id}")
        return dict(row)

    @staticmethod
    def _transcript(row: dict) -> list[dict]:
        try:
            return json.loads(row.get("follow_up_transcript") or "[]") or []
        except (TypeError, ValueError):
            return []

    def _save_transcript(self, cog_id: str, transcript: list[dict], rounds: int, extra: dict) -> None:
        conn = self._db()
        try:
            conn.execute(
                "UPDATE cognitions SET follow_up_transcript=?, follow_up_rounds=?, ai_extra=?, updated_at=? WHERE id=?",
                (json.dumps(transcript, ensure_ascii=False), rounds,
                 json.dumps(extra, ensure_ascii=False), _now(), cog_id),
            )
            conn.commit()
        finally:
            conn.close()

    # ── capture ────────────────────────────────────────────────────────
    def capture(self, clue: str, source: str = "capture") -> dict:
        clue = str(clue or "").strip()
        if not clue:
            raise ChatEngineError("CGP001", "clue 不能为空")

        def validate(d: Any) -> str | None:
            if not isinstance(d, dict):
                return "输出必须是 JSON 对象"
            if not str(d.get("question") or "").strip():
                return "缺少非空 question"
            if str(d.get("category")) not in CATEGORIES:
                return f"category 必须在 {list(CATEGORIES)} 之内"
            if str(d.get("domain")) not in DOMAINS:
                return f"domain 必须在 {list(DOMAINS)} 之内"
            return None

        data, comp = self.engine.complete_json(
            [ChatTurn("system", CAPTURE_SYSTEM),
             ChatTurn("user", f"【已验证材料】用户线索原文：{clue}\n请分类并提出一个追问。")],
            validator=validate,
        )
        trace_id = uuid.uuid4().hex
        conn = self._db()
        try:
            conn.execute(
                "INSERT INTO cognition_captures (trace_id,clue,question,category,domain,source,model,"
                "prompt_tokens,completion_tokens,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                (trace_id, clue, data["question"], data["category"], data["domain"], source,
                 comp.model, comp.prompt_tokens, comp.completion_tokens, _now()),
            )
            conn.commit()
        finally:
            conn.close()
        return {
            "traceId": trace_id, "question": data["question"],
            "category": data["category"], "domain": data["domain"],
            "generatedBy": "ollama-chat", "measured": comp.measured,
            "promptTokens": comp.prompt_tokens, "completionTokens": comp.completion_tokens,
        }

    # ── 共用的真多轮推进 ───────────────────────────────────────────────
    def _advance(self, cog_id: str, answer: str, goal_hint: str | None = None) -> dict:
        answer = str(answer or "").strip()
        if not answer:
            raise ChatEngineError("CGP002", "本轮回答不能为空")
        row = self._cog(cog_id)
        transcript = self._transcript(row)
        rounds = int(row.get("follow_up_rounds") or 0)
        max_rounds = int(self.settings.followup_max_rounds)

        msgs: list[ChatTurn] = [ChatTurn("system", REFINE_SYSTEM)]
        for t in transcript:
            if t.get("role") in ("user", "assistant") and t.get("content"):
                msgs.append(ChatTurn(t["role"], t["content"]))
        material = cognition_material(row, transcript, answer)
        hint = f"调用方建议的 goal：{goal_hint}。" if goal_hint else ""
        msgs.append(ChatTurn(
            "user",
            f"{material}\n\n这是第 {rounds + 1}/{max_rounds} 轮追问。{hint}"
            "请结合完整追问记录给出下一问与 goal。",
        ))

        def validate(d: Any) -> str | None:
            if not isinstance(d, dict):
                return "输出必须是 JSON 对象"
            if str(d.get("goal")) not in GOALS:
                return f"goal 必须在 {list(GOALS)} 之内"
            if d.get("goal") != "done" and not str(d.get("nextQuestion") or "").strip():
                return "goal 不是 done 时 nextQuestion 必须非空"
            return None

        data, comp = self.engine.complete_json(msgs, validator=validate)
        goal = str(data["goal"])
        next_question = str(data.get("nextQuestion") or "").strip() or None
        reason = str(data.get("reason") or "").strip()
        if rounds + 1 >= max_rounds:
            goal, next_question = "done", None
            reason = (reason + "；已达最大追问轮数").strip("；")

        now = _now()
        transcript.append({"role": "user", "content": answer, "timestamp": now})
        if next_question:
            transcript.append({"role": "assistant", "content": next_question, "timestamp": now})
        extra = {
            "lastGoal": goal, "lastReason": reason,
            "lastModel": comp.model, "lastMeasured": comp.measured,
            "lastPromptTokens": comp.prompt_tokens, "lastCompletionTokens": comp.completion_tokens,
        }
        self._save_transcript(cog_id, transcript, rounds + 1, extra)
        return {
            "goal": goal, "nextQuestion": next_question, "reason": reason,
            "roundsUsed": rounds + 1, "maxRounds": max_rounds,
            "measured": comp.measured, "model": comp.model,
            "repairCount": comp.repair_count,
        }

    # ── refine（M9 契约）───────────────────────────────────────────────
    def refine(self, cog_id: str, answer: str, goal: str | None = None) -> dict:
        if goal is not None and goal not in GOALS:
            raise ChatEngineError("CGP003", f"goal 必须在 {list(GOALS)} 之内")
        adv = self._advance(cog_id, answer, goal)
        draft = self.draft(cog_id) if adv["goal"] == "done" else None
        return {
            "nextQuestion": adv["nextQuestion"], "goal": adv["goal"], "draft": draft,
            "cogId": cog_id, "roundsUsed": adv["roundsUsed"], "maxRounds": adv["maxRounds"],
            "generatedBy": "ollama-chat", "measured": adv["measured"],
        }

    # ── follow-up（profile 契约）──────────────────────────────────────
    def followup(self, cog_id: str, answer: str) -> dict:
        adv = self._advance(cog_id, answer)
        row = self._cog(cog_id)
        return {
            "log": self.cog_out(row),
            "followUp": {
                "cogId": cog_id,
                "question": adv["nextQuestion"] or "",
                "roundsUsed": adv["roundsUsed"],
                "maxRounds": adv["maxRounds"],
                "done": adv["goal"] == "done",
                "goal": adv["goal"],
            },
            "generatedBy": "ollama-chat", "measured": adv["measured"],
        }

    # ── 结构化草稿 ─────────────────────────────────────────────────────
    def draft(self, cog_id: str) -> dict:
        row = self._cog(cog_id)
        transcript = self._transcript(row)

        def validate(d: Any) -> str | None:
            if not isinstance(d, dict):
                return "输出必须是 JSON 对象"
            required = ("process", "experience_narrative", "reusable_method", "claim",
                        "evidence", "boundary", "persona_phrasing", "summary", "cogId")
            missing = [k for k in required if k not in d]
            if missing:
                return f"缺少字段：{missing}"
            if str(d.get("cogId")) != cog_id:
                return "cogId 必须等于真实条目 id"
            return None

        data, comp = self.engine.complete_json(
            [ChatTurn("system", DRAFT_SYSTEM),
             ChatTurn("user", cognition_material(row, transcript) + "\n请生成结构化草稿。")],
            validator=validate,
        )
        draft = {k: data.get(k) for k in (
            "process", "experience_narrative", "reusable_method", "claim",
            "evidence", "boundary", "persona_phrasing", "summary")}
        draft["cogId"] = cog_id
        conn = self._db()
        try:
            conn.execute(
                "INSERT INTO cognition_drafts "
                "(cog_id,draft_json,model,measured,created_at,status,resolved_at) "
                "VALUES (?,?,?,?,?,?,NULL) ON CONFLICT(cog_id) DO UPDATE SET "
                "draft_json=excluded.draft_json, model=excluded.model, "
                "measured=excluded.measured, created_at=excluded.created_at, "
                "status='pending', resolved_at=NULL",
                (cog_id, json.dumps(draft, ensure_ascii=False), comp.model,
                 1 if comp.measured else 0, _now(), "pending"),
            )
            conn.commit()
        finally:
            conn.close()
        return {**draft, "generatedBy": "ollama-chat", "measured": comp.measured}

    # ── 真实统计 ───────────────────────────────────────────────────────
    def _matrix(self) -> tuple[dict[tuple[str, str], int], list[dict], list[dict]]:
        conn = self._db()
        try:
            rows = conn.execute("SELECT category, domain, COUNT(*) n FROM cognitions GROUP BY category, domain").fetchall()
        finally:
            conn.close()
        counts: dict[tuple[str, str], int] = {}
        for r in rows:
            counts[(str(r["category"]), str(r["domain"]))] = int(r["n"])
        threshold = int(self.settings.cognition_thin_threshold)
        thin = [{"category": c, "domain": d} for (c, d), n in counts.items() if n < threshold]
        existing = set(counts)
        to_fill = [{"category": c, "domain": d}
                   for c in CATEGORIES for d in DOMAINS if (c, d) not in existing]
        return counts, thin, to_fill

    def cluster(self) -> dict:
        counts, thin, to_fill = self._matrix()
        return {"toFill": to_fill, "thin": thin,
                "totalCells": len(CATEGORIES) * len(DOMAINS),
                "filledCells": len(counts), "source": "cognitions"}

    def coverage(self) -> dict:
        counts, thin, to_fill = self._matrix()
        threshold = int(self.settings.cognition_thin_threshold)
        entries = [
            {"category": c, "domain": d, "itemCount": n,
             "thinness": round(max(0.0, 1.0 - n / max(1, threshold)), 3)}
            for (c, d), n in sorted(counts.items())
        ]
        conn = self._db()
        try:
            nodes = conn.execute(
                "SELECT domain, COUNT(*) n FROM system_nodes WHERE confirmed_at IS NOT NULL GROUP BY domain"
            ).fetchall()
        finally:
            conn.close()
        return {"entries": entries, "toFill": to_fill, "thin": thin,
                "systemByDomain": {str(r["domain"]): int(r["n"]) for r in nodes},
                "source": "cognitions+system_nodes"}

    # ── 创建后的第一问（真实 LLM，不是预置问题）────────────────────────
    def initial_question(self, cog_id: str) -> dict:
        row = self._cog(cog_id)

        def validate(d: Any) -> str | None:
            if not isinstance(d, dict):
                return "输出必须是 JSON 对象"
            if str(d.get("goal")) not in GOALS:
                return f"goal 必须在 {list(GOALS)} 之内"
            if not str(d.get("nextQuestion") or "").strip():
                return "缺少非空 nextQuestion"
            return None

        data, comp = self.engine.complete_json(
            [ChatTurn("system", REFINE_SYSTEM),
             ChatTurn("user", cognition_material(row) +
                      "\n这是第 1 轮追问，请针对这条认知原文提出第一个具体问题并给出 goal。")],
            validator=validate,
        )
        question = str(data["nextQuestion"]).strip()
        transcript = [{"role": "assistant", "content": question, "timestamp": _now()}]
        self._save_transcript(cog_id, transcript, 0, {
            "lastGoal": data["goal"], "lastReason": str(data.get("reason") or ""),
            "lastModel": comp.model, "lastMeasured": comp.measured,
        })
        return {
            "log": self.cog_out(self._cog(cog_id)),
            "followUp": {"cogId": cog_id, "question": question, "roundsUsed": 0,
                         "maxRounds": int(self.settings.followup_max_rounds),
                         "done": False, "goal": str(data["goal"])},
            "generatedBy": "ollama-chat", "measured": comp.measured,
        }

    # ── 单个话题的真实输出 ─────────────────────────────────────────────
    def topic(self, topic_id: str) -> dict | None:
        conn = self._db()
        try:
            row = conn.execute("SELECT * FROM cognition_topics WHERE id=?", (topic_id,)).fetchone()
            if not row:
                return None
            d = dict(row)
            piece_count = int(conn.execute(
                "SELECT COUNT(*) FROM cognitions WHERE topic_id=?", (topic_id,)
            ).fetchone()[0])
        finally:
            conn.close()
        try:
            order = json.loads(d.get("sort_order") or "[]")
        except (TypeError, ValueError):
            order = []
        return {
            "id": d["id"], "title": d["title"], "sortOrder": order,
            "pieceCount": piece_count, "status": d.get("status") or "open",
            "createdAt": d["created_at"], "updatedAt": d["updated_at"],
        }

    def topics(self) -> dict:
        conn = self._db()
        try:
            rows = conn.execute("SELECT * FROM cognition_topics ORDER BY created_at DESC").fetchall()
            counts = {str(r["topic_id"]): int(r["n"]) for r in conn.execute(
                "SELECT topic_id, COUNT(*) n FROM cognitions WHERE topic_id IS NOT NULL GROUP BY topic_id"
            ).fetchall()}
        finally:
            conn.close()
        items = []
        for r in rows:
            d = dict(r)
            try:
                order = json.loads(d.get("sort_order") or "[]")
            except (TypeError, ValueError):
                order = []
            items.append({
                "id": d["id"], "title": d["title"], "sortOrder": order,
                "pieceCount": counts.get(d["id"], 0),
                "status": d.get("status") or "open",
                "createdAt": d["created_at"], "updatedAt": d["updated_at"],
            })
        return {"items": items, "total": len(items), "page": 1,
                "pageSize": 20, "totalPages": 1 if items else 0}


__all__ = ["CognitionService"]
