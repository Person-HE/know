"""阶段 6：引导式画像采集（真多轮）。

每一轮的问题都由本地 LLM 基于**已落库的完整访谈记录**生成；访谈历史
以 Ollama messages 数组形式逐条送入（assistant=历次提问，user=用户回答），
不是把历史拼成一段文字冒充多轮。LLM 不可用时如实抛错，不返回预置问题。
"""
from __future__ import annotations

import json
import logging
from typing import Any, Callable

from know_rag.chat.engine import ChatEngine, ChatEngineError, ChatTurn
from know_rag.chat.prompts import ONBOARDING_SYSTEM
from know_rag.config import Settings, get_settings

_log = logging.getLogger("know_rag.chat.onboarding")


def _now() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class OnboardingService:
    def __init__(self, engine: ChatEngine, db_factory: Callable[[], Any], settings: Settings | None = None):
        self.engine = engine
        self._db = db_factory
        self.settings = settings or get_settings()

    # ── profile 行 ──────────────────────────────────────────────────────
    def _ensure_row(self, conn) -> None:
        conn.execute(
            "INSERT OR IGNORE INTO profile (id, tags, preferences, onboarding_done, "
            "onboarding_max_rounds, onboarding_transcript, updated_at) "
            "VALUES (1, '[]', '{}', 0, ?, '[]', ?)",
            (int(self.settings.onboarding_max_rounds), _now()),
        )

    def _read(self, conn) -> tuple[list[dict], int, bool]:
        row = conn.execute("SELECT * FROM profile WHERE id=1").fetchone()
        if not row:
            return [], int(self.settings.onboarding_max_rounds), False
        try:
            rounds = json.loads(row["onboarding_transcript"] or "[]")
        except (TypeError, ValueError):
            rounds = []
        return rounds, int(row["onboarding_max_rounds"] or self.settings.onboarding_max_rounds), bool(row["onboarding_done"])

    @staticmethod
    def _write(conn, rounds: list[dict], max_rounds: int | None = None) -> None:
        if max_rounds is None:
            conn.execute(
                "UPDATE profile SET onboarding_transcript=?, updated_at=? WHERE id=1",
                (json.dumps(rounds, ensure_ascii=False), _now()),
            )
        else:
            conn.execute(
                "UPDATE profile SET onboarding_transcript=?, onboarding_max_rounds=?, "
                "onboarding_done=0, updated_at=? WHERE id=1",
                (json.dumps(rounds, ensure_ascii=False), max_rounds, _now()),
            )
        conn.commit()

    # ── 真多轮 messages ────────────────────────────────────────────────
    @staticmethod
    def _messages(rounds: list[dict], instruction: str) -> list[ChatTurn]:
        msgs = [ChatTurn("system", ONBOARDING_SYSTEM)]
        for r in rounds:
            if r.get("question"):
                msgs.append(ChatTurn("assistant", r["question"]))
            if r.get("answer"):
                msgs.append(ChatTurn("user", r["answer"]))
        msgs.append(ChatTurn("user", instruction))
        return msgs

    def _ask(self, rounds: list[dict], instruction: str) -> tuple[str, dict]:
        data, comp = self.engine.complete_json(
            self._messages(rounds, instruction),
            validator=lambda d: None if isinstance(d, dict) and str(d.get("question") or "").strip()
            else "缺少非空 question 字段",
        )
        question = str(data["question"]).strip()
        return question, {
            "generatedBy": "ollama-chat",
            "model": comp.model,
            "measured": comp.measured,
            "promptTokens": comp.prompt_tokens,
            "completionTokens": comp.completion_tokens,
            "repairCount": comp.repair_count,
        }

    # ── 对外接口 ───────────────────────────────────────────────────────
    def start(self, max_rounds: int | None = None) -> dict:
        limit = int(self.settings.onboarding_max_rounds_limit)
        chosen = int(max_rounds) if max_rounds is not None else int(self.settings.onboarding_max_rounds)
        if not 1 <= chosen <= limit:
            raise ChatEngineError("PRP001", f"maxRounds 必须在 1..{limit} 之间",
                                  context={"value": max_rounds})
        question, meta = self._ask([], "这是第 1 轮，用户还没有回答过任何问题。请提出第一个开放式问题。")
        conn = self._db()
        try:
            self._ensure_row(conn)
            self._write(conn, [{"question": question, "answer": ""}], chosen)
        finally:
            conn.close()
        return {"question": question, "round": 1, **meta,
                "maxRounds": chosen, "transcriptLength": 1}

    def submit(self, answer: str) -> dict:
        answer = str(answer or "").strip()
        if not answer:
            raise ChatEngineError("PRP002", "本轮回答不能为空")
        conn = self._db()
        try:
            self._ensure_row(conn)
            rounds, max_rounds, _ = self._read(conn)
            if not rounds:
                raise ChatEngineError("PRP003", "尚未开始引导采集，请先调用 start")
            # 把本轮回答填进最近一个待答问题
            target = None
            for r in reversed(rounds):
                if not r.get("answer"):
                    target = r
                    break
            if target is None:
                raise ChatEngineError("PRP003", "没有待回答的问题，请先调用 start")
            target["answer"] = answer
            answered = sum(1 for r in rounds if r.get("answer"))
            if answered >= max_rounds:
                self._write(conn, rounds)
                return {"question": "", "round": len(rounds), "done": True,
                        "generatedBy": "none", "reason": "reached_max_rounds",
                        "maxRounds": max_rounds, "transcriptLength": len(rounds)}
        finally:
            conn.close()

        question, meta = self._ask(
            rounds,
            f"已完成 {answered}/{max_rounds} 轮。请基于上面的完整访谈记录，"
            "针对用户最后一次回答里的具体内容，提出下一个开放式问题。",
        )
        rounds.append({"question": question, "answer": ""})
        conn = self._db()
        try:
            self._write(conn, rounds)
        finally:
            conn.close()
        return {"question": question, "round": len(rounds), "done": False, **meta,
                "maxRounds": max_rounds, "transcriptLength": len(rounds)}

    def reset(self) -> dict:
        conn = self._db()
        try:
            self._ensure_row(conn)
            conn.execute(
                "UPDATE profile SET onboarding_done=0, onboarding_transcript='[]', updated_at=? WHERE id=1",
                (_now(),),
            )
            conn.commit()
        finally:
            conn.close()
        return {"onboardingDone": False}

    def finalize(self) -> dict:
        conn = self._db()
        try:
            self._ensure_row(conn)
            conn.execute("UPDATE profile SET onboarding_done=1, updated_at=? WHERE id=1", (_now(),))
            conn.commit()
        finally:
            conn.close()
        return {"onboardingDone": True}


__all__ = ["OnboardingService"]
