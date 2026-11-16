"""阶段 6 真实回归：chatService 真多轮 LLM + profile/cognitions/system-nodes。

前置：真实 uvicorn 后端 127.0.0.1:3800、Ollama 在线且 qwen2.5:7b / bge-m3 已装。

决定性判据不是「接口返回 200」，而是：
- 第二轮 /ask 能答出**只在第一轮用户消息里出现过、材料里没有**的代号；
- 第二轮 promptTokens 严格大于第一轮（历史真的进了 /api/chat 的 messages）；
- 清空会话按 sessionId 精确删除，且消息先于会话被删除、返回真实计数；
- 所有候选节点的 evidenceCogIds 都是真实存在的认知 id，且编造数字被闸门拦下；
- LLM 不可用时如实抛错误码，不返回任何预置答案。
"""
from __future__ import annotations

import importlib
import json
import os
import sqlite3
import sys
import time
from pathlib import Path

import httpx

BASE = os.environ.get("KB_BASE", "http://127.0.0.1:3800")
OLLAMA = "http://127.0.0.1:11434"
DB = Path("D:/projects/SystemSOP/Know/kb-data/know_v1.db")
FAILS: list[str] = []

CATEGORIES = {"experience", "method", "viewpoint", "reasoning", "summary"}
DOMAINS = {"tech", "work", "study", "creation", "life", "social", "health", "finance", "self", "ai"}
GOALS = {"boundary", "evidence", "phrasing", "done"}
NODE_TYPES = {"identity", "principle", "model", "framework", "heuristic", "boundary"}

SECRET = "Zephyr-42"


def check(cond: bool, label: str, detail=None) -> None:
    print(("PASS" if cond else "FAIL"), label, "|",
          (json.dumps(detail, ensure_ascii=False)[:600] if not isinstance(detail, str)
           else detail[:600]) if detail is not None else "")
    if not cond:
        FAILS.append(label)


def api(method: str, path: str, *, token: str, timeout=300.0, **kw):
    with httpx.Client(trust_env=False, timeout=timeout) as c:
        return c.request(method, BASE + path, headers={"X-KB-Local-Token": token}, **kw)


def data(r) -> dict:
    return r.json().get("data") or {}


def db_rows(sql: str, args=()) -> list[dict]:
    conn = sqlite3.connect(str(DB))
    conn.row_factory = sqlite3.Row
    try:
        return [dict(x) for x in conn.execute(sql, args).fetchall()]
    finally:
        conn.close()


def failure_semantics() -> None:
    """LLM 离线与非法结构化输出必须如实失败（与后端 DB 状态无关）。"""
    from dataclasses import replace

    from know_rag.ai.provider import ProviderConfig, ProviderService
    from know_rag.chat import ChatEngine, ChatEngineError, ChatTurn, parse_json_content

    bad_cfg = replace(ProviderConfig.from_settings(), base_url="http://127.0.0.1:1",
                      llm_timeout_s=0.5, llm_max_retries=0)
    bad = ChatEngine(ProviderService(bad_cfg))
    try:
        bad.complete([ChatTurn("system", "test"), ChatTurn("user", "test")])
        check(False, "LLM 离线时必须抛错而不是返回兜底答案")
    except ChatEngineError as exc:
        check(exc.code in {"AIF001", "AIF002"},
              "LLM 离线如实抛 AIF001/AIF002 错误码",
              {"code": exc.code, "message": exc.message[:120]})
    try:
        parse_json_content("这不是 JSON，也没有括号")
        check(False, "非法 JSON 必须被拒绝")
    except ValueError:
        check(True, "非法结构化输出被真实拒绝（进入修复回路）")
    check(parse_json_content('```json\n{"a": 1}\n```') == {"a": 1},
          "真实模型常见的代码围栏能被正确剥离")


def main() -> int:
    with httpx.Client(trust_env=False, timeout=10.0) as c:
        token = c.get(BASE + "/internal/bootstrap").json()["token"]
    with httpx.Client(trust_env=False, timeout=10.0) as c:
        health = c.get(BASE + "/internal/task-health").json()
    check(next((r["version"] for r in health.get("runners", [])
                if r.get("type") == "graph"), None) == 2,
          "连到阶段4/5 新后端（graph runner v2）")

    g0 = data(api("GET", "/api/v1/system-nodes/graph", token=token))
    check("meta" in g0 and g0["meta"]["source"].startswith("system_nodes"),
          "连到阶段6 新后端（体系图谱带真实来源 meta）", list(g0.keys()))

    # 专用小 KB：历史回归留下过 3000 文档的大库，用它会把真多轮验证拖进全量索引
    newkb = data(api("POST", "/api/v1/knowledge-bases", token=token, json={
        "name": "stage6-multiturn-" + str(int(time.time())),
        "description": "阶段6 真多轮回归专用（仅两篇文档）",
    }))
    kb_id = int(newkb.get("id") or 0)
    check(kb_id > 0, "创建阶段6 专用真实知识库", {"id": kb_id, "name": newkb.get("name")})

    # ── 1. 真多轮 RAG ──────────────────────────────────────────────────
    doc = api("POST", f"/api/v1/knowledge-bases/{kb_id}/documents", token=token,
              json={"relPath": "stage6/codename.md", "content": (
                  "# 项目代号记录规范\n\n"
                  "本知识库用于记录项目代号、代号命名与代号管理等元信息。\n"
                  "项目代号由使用者自行设定。本文档不记录任何具体代号取值，"
                  "也不包含任何代号实例的列表。\n"
                  "讨论项目代号时，应区分「代号」与「项目名称」。\n"
              )})
    check(doc.status_code == 200 and data(doc).get("relPath") == "stage6/codename.md",
          "写入真实测试文档（材料含『项目代号』但不含代号取值）", data(doc).get("relPath"))

    sess1 = data(api("POST", f"/api/v1/knowledge-bases/{kb_id}/chat/sessions",
                     token=token, json={}))["sessionId"]
    q1 = f"我的项目代号是 {SECRET}。请结合知识库说明项目代号记录规范。"
    r1 = data(api("POST", f"/api/v1/knowledge-bases/{kb_id}/ask", token=token,
                  json={"query": q1, "sessionId": sess1}))
    check(r1.get("generatedBy") == "ollama-chat" and r1.get("history", {}).get("historyTurns") == 0,
          "第1轮是真 LLM 生成且无历史", {"by": r1.get("generatedBy"),
                                    "history": r1.get("history", {}).get("historyTurns")})
    check((r1.get("tokenUsage") or {}).get("measured") is True,
          "第1轮 tokenUsage 为模型真实计数", r1.get("tokenUsage"))

    q2 = "我刚才说的项目代号是什么？只回答代号本身，不要展开。"
    r2 = data(api("POST", f"/api/v1/knowledge-bases/{kb_id}/ask", token=token,
                  json={"query": q2, "sessionId": sess1}))
    check(SECRET in str(r2.get("answer", "")),
          "【决定性】第2轮答出只在历史中出现、材料里没有的代号（真多轮）",
          {"answer": str(r2.get("answer", ""))[:200]})
    check(r2.get("history", {}).get("historyTurns", 0) >= 1,
          "第2轮历史确实进入上下文", r2.get("history"))
    p1 = (r1.get("tokenUsage") or {}).get("promptTokens") or 0
    p2 = (r2.get("tokenUsage") or {}).get("promptTokens") or 0
    check(p2 > p1, "【决定性】第2轮 promptTokens 大于第1轮（历史真的进了 messages）",
          {"round1": p1, "round2": p2})

    msgs = data_list(api("GET", f"/api/v1/knowledge-bases/{kb_id}/chat/sessions/{sess1}/messages",
                         token=token))
    check(len(msgs) == 4 and [m["role"] for m in msgs] == ["user", "assistant", "user", "assistant"],
          "一问一答真实落库 4 条", [(m["role"], m["content"][:24]) for m in msgs])
    asst = [m for m in msgs if m["role"] == "assistant"]
    check(all(m.get("citations") for m in asst) and all(m.get("tokenUsage") for m in asst),
          "历史消息带真实 citations 与 tokenUsage（不再恒为空）",
          {"citations": len(asst[0].get("citations") or []),
           "usage": asst[0].get("tokenUsage")})
    db_msg = db_rows("SELECT COUNT(*) n FROM chat_messages WHERE session_id=?", (sess1,))[0]["n"]
    check(db_msg == 4, "SQLite 中历史消息真实为 4 行", db_msg)

    # ── 2. clearSession 精确删除 ───────────────────────────────────────
    sess2 = data(api("POST", f"/api/v1/knowledge-bases/{kb_id}/chat/sessions",
                     token=token, json={}))["sessionId"]
    cleared = data(api("POST", f"/api/v1/knowledge-bases/{kb_id}/chat/sessions", token=token,
                       json={"sessionId": sess1, "action": "clear"}))
    check(cleared.get("deleted") == 1 and cleared.get("messagesDeleted") == 4,
          "clear 返回真实删除计数（消息先删、会话后删）", cleared)
    after = data_list(api("GET", f"/api/v1/knowledge-bases/{kb_id}/chat/sessions/{sess1}/messages",
                          token=token))
    sessions = data(api("GET", f"/api/v1/knowledge-bases/{kb_id}/chat/sessions", token=token))
    ids = [s["id"] for s in sessions.get("items", [])]
    check(after == [] and sess1 not in ids and sess2 in ids,
          "clear 只删指定会话，其他会话保留且无孤儿消息", {"remaining": ids, "msgs": len(after)})
    orphan = db_rows("SELECT COUNT(*) n FROM chat_messages WHERE session_id=?", (sess1,))[0]["n"]
    check(orphan == 0, "数据库中不残留孤儿消息", orphan)

    # ── 3. onboarding 真多轮 ───────────────────────────────────────────
    api("POST", "/api/v1/profile:onboarding:reset", token=token, json={})
    start = data(api("POST", "/api/v1/profile/onboarding/start", token=token,
                     json={"maxRounds": 2}))
    check(start.get("generatedBy") == "ollama-chat" and start.get("measured") is True
          and start.get("question") and start["question"] != "你最想建立哪方面的认知纵深？",
          "onboarding 首问由真实 LLM 生成，不是预置问题",
          {"q": start.get("question"), "by": start.get("generatedBy")})
    a1 = "我在做一个本地知识库桌面应用，后端是纯 Python。"
    rnd1 = data(api("POST", "/api/v1/profile/onboarding/round", token=token,
                    json={"answer": a1}))
    check(rnd1.get("question") and rnd1["question"] != "能举个具体例子吗？"
          and rnd1["question"] != start["question"] and rnd1.get("done") is False,
          "第2问基于上一轮回答重新生成且未重复", {"q": rnd1.get("question")})
    prof = data(api("GET", "/api/v1/profile", token=token))
    transcript = prof.get("onboardingTranscript") or []
    check(len(transcript) >= 2 and any(t.get("answer") == a1 for t in transcript),
          "访谈 transcript 真实落库累积", transcript)
    rnd2 = data(api("POST", "/api/v1/profile/onboarding/round", token=token,
                    json={"answer": "用 SQLite 加 sqlite-vec 存向量。"}))
    check(rnd2.get("done") is True, "达到 maxRounds 如实 done", rnd2)
    api("POST", "/api/v1/profile:onboarding:reset", token=token, json={})
    check(data(api("GET", "/api/v1/profile", token=token)).get("onboardingTranscript") == [],
          "reset 真实清空 transcript")

    # ── 4. cognitions：capture / 追问 / refine / draft / 统计 ───────────
    cog = data(api("POST", "/api/v1/cognitions", token=token, json={
        "content": "我在本机用 Ollama 部署了 bge-m3 嵌入模型，向量维度 1024。",
        "domain": "tech", "category": "experience"}))
    cid = (cog.get("log") or {}).get("id")
    check(bool(cid) and (cog.get("followUp") or {}).get("question"),
          "创建认知后由 LLM 真实生成首问（followUp 不再为 null）",
          {"id": cid, "q": (cog.get("followUp") or {}).get("question")})
    check(bool((cog.get("log") or {}).get("followUpTranscript")),
          "首问真实写入 followUpTranscript")

    fup = data(api("POST", f"/api/v1/profile/cognitions/{cid}/answer", token=token,
                   json={"answer": "装模型时先查 /api/tags，再 pull，最后用 /api/embed 验证 1024 维。"}))
    check((fup.get("followUp") or {}).get("roundsUsed") == 1
          and (fup.get("log") or {}).get("followUpRounds") == 1,
          "追问轮数真实递增且落库", {"rounds": (fup.get("followUp") or {}).get("roundsUsed")})
    check(len((fup.get("log") or {}).get("followUpTranscript") or []) >= 3,
          "追问 transcript 真实累积 user/assistant", (fup.get("log") or {}).get("followUpTranscript"))
    check((fup.get("followUp") or {}).get("question") != "还有具体证据或反例吗？",
          "追问不是硬编码问题", (fup.get("followUp") or {}).get("question"))

    cap = data(api("POST", "/api/v1/cognitions/capture", token=token,
                   json={"clue": "写简历时容易把自己「了解」的技术写成「做过」"}))
    check(cap.get("category") in CATEGORIES and cap.get("domain") in DOMAINS
          and cap.get("question") != "对这条认知补充更多证据？" and cap.get("measured") is True,
          "capture 分类/追问来自真实 LLM 且受控词表内",
          {"category": cap.get("category"), "domain": cap.get("domain"), "q": cap.get("question")})
    trace = db_rows("SELECT * FROM cognition_captures WHERE trace_id=?", (cap.get("traceId"),))
    check(len(trace) == 1 and trace[0]["clue"], "capture 的 traceId 有真实落库记录", len(trace))

    ref = data(api("POST", "/api/v1/cognitions/refine", token=token,
                   json={"cogId": cid, "answer": "只有在 bge-m3 可用时才用 1024 维", "goal": "boundary"}))
    check(ref.get("goal") in GOALS and ref.get("generatedBy") == "ollama-chat",
          "refine 真实 LLM 输出合法 goal", {"goal": ref.get("goal"), "q": ref.get("nextQuestion")})

    draft = data(api("POST", f"/api/v1/cognitions/draft/{cid}", token=token, json={}))
    check(all(k in draft for k in ("process", "evidence", "claim", "summary", "boundary"))
          and draft.get("generatedBy") == "ollama-chat" and draft.get("cogId") == cid,
          "draft 是真实结构化 CognitionDraft（非字符串骨架）", list(draft.keys()))
    check(len(db_rows("SELECT * FROM cognition_drafts WHERE cog_id=?", (cid,))) == 1,
          "draft 真实落库 cognition_drafts")

    cov = data(api("GET", "/api/v1/profile/coverage", token=token))
    check(bool(cov.get("entries")) and cov.get("source") == "cognitions+system_nodes",
          "coverage entries 由真实 SQL 统计，不再恒空", {"entries": len(cov.get("entries") or [])})
    clu = data(api("POST", "/api/v1/cognitions/cluster", token=token, json={}))
    check(len(clu.get("toFill") or []) > 1 and clu.get("filledCells", 0) >= 1,
          "cluster.toFill 由词表笛卡尔积真实计算", {"toFill": len(clu.get("toFill") or []),
                                                "filled": clu.get("filledCells")})
    topic = data(api("POST", "/api/v1/profile/topics", token=token, json={"title": "阶段6 真实主题"}))
    topics = data(api("GET", "/api/v1/profile/topics", token=token))
    check(any(t["id"] == topic.get("id") for t in topics.get("items", []))
          and "sortOrder" in topic and "pieceCount" in topic,
          "topics 真实读回且带完整契约字段", {"id": topic.get("id"), "total": topics.get("total")})

    # ── 5. system-nodes：生成 / 反编造 / 图谱 / 确认 / 合并 / 矛盾 ─────
    from know_rag.chat.system_nodes import SystemNodeService
    fabricated = SystemNodeService._fabricated_numbers("用了 999 小时完成 8 个模块", ["用了 3 小时"])
    check(set(fabricated) == {"999", "8"}, "反编造数字闸门能识别材料外的数值", fabricated)

    generated = data_list(api("POST", "/api/v1/system-nodes/generate", token=token,
                              json={"domain": "tech"}))
    real_cogs = {c["id"] for c in data(api("GET", "/api/v1/cognitions", token=token)).get("items", [])}
    check(bool(generated) and all(c.get("type") in NODE_TYPES for c in generated),
          "候选节点由真实认知生成且 type 在受控词表内",
          [{"title": c.get("title"), "type": c.get("type")} for c in generated])
    check(all(c.get("evidenceCogIds") and set(c["evidenceCogIds"]) <= real_cogs for c in generated),
          "所有 evidenceCogIds 都是真实存在的认知 id",
          [c.get("evidenceCogIds") for c in generated])
    check(all("反编造优先" not in str(c.get("title")) for c in generated),
          "不再返回硬编码『反编造优先』候选", [c.get("title") for c in generated])
    check(all(c.get("confirmedAt") is None and c.get("id", "").startswith("node-") for c in generated),
          "候选真实落库且未确认", [c.get("id") for c in generated])
    ev = db_rows("SELECT * FROM system_node_evidence WHERE node_id=?",
                 (generated[0]["id"],)) if generated else []
    check(bool(ev) and ev[0]["cog_id"] in real_cogs, "候选的证据边真实落库", ev[:1])

    graph = data(api("GET", "/api/v1/system-nodes/graph?domain=tech", token=token))
    check(bool(graph.get("edges")) and all(
        e.get("color") in {"green", "red", "orange", "gray"} for e in graph["edges"]),
        "体系图谱返回真实证据边与颜色（不再恒为空）",
        {"nodes": len(graph.get("nodes") or []), "edges": len(graph.get("edges") or [])})
    cg = data(api("GET", "/api/v1/cognitive-system/graph", token=token))
    check(bool(cg.get("edges")), "cognitive-system/graph 同样返回真实边", len(cg.get("edges") or []))

    if not generated:
        # 真实缺陷时不让脚本 IndexError 崩掉，明确记账并继续跑失败如实校验
        check(False, "generate 无候选：节点确认/合并/矛盾链路未验证", "skipped")
        failure_semantics()
        print("\n=== FAILS ===", FAILS)
        return 1
    node_id = generated[0]["id"]
    confirmed = data(api("POST", f"/api/v1/system-nodes/{node_id}/confirm", token=token, json={}))
    check(confirmed.get("confirmedAt") and confirmed.get("title") == generated[0]["title"]
          and confirmed.get("title") != "已确认节点",
          "confirm 返回真实节点（不是硬编码『已确认节点』）", {"title": confirmed.get("title")})

    second = data(api("POST", "/api/v1/system-nodes", token=token, json={
        "type": "principle", "title": "阶段6 手工节点", "statement": "维度必须与向量表声明一致",
        "domain": "tech"}))
    merged = data(api("POST", "/api/v1/system-nodes/merge", token=token, json={
        "ids": [node_id, second["id"]], "title": "阶段6 合并节点",
        "statement": "维度必须与向量表声明一致，且嵌入模型变更时要重建向量表",
        "rationale": "合并两条真实节点", "domain": "tech"}))
    listed = {n["id"] for n in data(api("GET", "/api/v1/system-nodes", token=token)).get("items", [])}
    check(merged.get("id") in listed and node_id not in listed and second["id"] not in listed
          and len(merged.get("mergedFrom") or []) == 2,
          "merge 真实落库、旧节点删除、证据迁移", {"new": merged.get("id"), "from": merged.get("mergedFrom")})
    moved = db_rows("SELECT COUNT(*) n FROM system_node_evidence WHERE node_id=?", (merged["id"],))[0]["n"]
    check(moved >= 1, "merge 后证据边真实迁移到新节点", moved)

    # 专用域造一对明显矛盾的材料，验证 conflicts 真的调用了 LLM 判定
    hcog = data(api("POST", "/api/v1/cognitions", token=token, json={
        "content": "膝盖受伤之后我已经三个月没有跑步了", "domain": "finance"}))
    hcid = (hcog.get("log") or {}).get("id")
    hnode = data(api("POST", "/api/v1/system-nodes", token=token, json={
        "type": "principle", "title": "每日跑步", "statement": "我每天跑步，从不间断",
        "domain": "finance"}))
    conflicts = data_list(api("GET", f"/api/v1/system-nodes/conflicts?domain=finance&cogId={hcid}",
                              token=token))
    check(isinstance(conflicts, list), "conflicts 返回数组契约", conflicts[:1])
    try:
        v1mod = importlib.import_module("know_rag.api.v1")
        detail = v1mod._CHAT_NODES.conflicts("finance", hcid)
        check(detail.get("pairsJudged", 0) >= 1 and detail.get("generatedBy") == "ollama-chat",
              "conflicts 真实逐对调用 LLM 判定（非恒空返回）",
              {"pairs": detail.get("pairsJudged"), "found": len(detail.get("items") or []),
               "by": detail.get("generatedBy")})
        if detail.get("items"):
            check(all(x.get("nodeId") and x.get("cogId") for x in detail["items"]),
                  "检出的矛盾引用真实 nodeId/cogId", detail["items"][0])
    except Exception as exc:
        check(False, "conflicts 领域层判定可复核", str(exc))
    check(hnode.get("id"), "矛盾测试节点真实创建", hnode.get("id"))

    # ── 6. 失败如实（领域层）──────────────────────────────────────────
    failure_semantics()

    print("\n=== FAILS ===", FAILS)
    return 1 if FAILS else 0


def data_list(r) -> list:
    d = r.json().get("data")
    return d if isinstance(d, list) else []


if __name__ == "__main__":
    sys.exit(main())
