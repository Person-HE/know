"""阶段 4 真实回归测试：图谱两阶段关系抽取（向量召回 + LLM 判定 8 类型）。

前置：真实 uvicorn 后端监听 127.0.0.1:3800、Ollama 在线且已装
bge-m3 与 qwen2.5:7b。全部断言走真实 HTTP / 真实 SQLite / 真实模型，
不使用任何 mock 后端；只有「AI 服务整体不可用」的领域语义用注入式回调验证。

运行：
    PYTHONPATH=src .venv/Scripts/python.exe tests/test_stage4_graph.py
"""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

import httpx

BASE = os.environ.get("KB_BASE", "http://127.0.0.1:3800")
ROOT = Path("D:/projects/SystemSOP/Know/kb-data")
FAILS: list[str] = []


def check(cond: bool, label: str, detail=None) -> None:
    if cond:
        print("PASS", label, "|", detail if detail is not None else "")
    else:
        print("FAIL", label, "|", detail if detail is not None else "")
        FAILS.append(label)


def detail(label: str, value) -> None:
    print("DETAIL", label, json.dumps(value, ensure_ascii=False)[:900]
          if not isinstance(value, str) else value[:900])


DOCS = {
    "00_rag_overview.md": """# RAG 总览
检索增强生成（RAG）系统由四个步骤组成：文档切分、向量嵌入、向量检索、答案生成。
我们认为向量检索是整条链路的关键，语义相近的文档应当被优先召回。
本知识库所有后续文档都围绕这条链路展开。
""",
    "01_bge_embedding.md": """# bge-m3 嵌入模型
本文延续《RAG 总览》的第二步，专门讨论向量嵌入的落地选择。
bge-m3 输出 1024 维向量，中文语义表现稳定，配合 L2 归一化可直接做余弦检索。
嵌入结果写入 sqlite-vec 的 vec0 虚拟表，供后续 KNN 查询使用。
""",
    "02_sqlite_vec.md": """# sqlite-vec 向量检索实测
sqlite-vec 的 vec0 虚拟表支持 KNN 查询与元数据列下推。
我们在《RAG 总览》第三步的实测中，用 20 个文本块做召回，语义命中率符合预期，
为「向量检索是关键步骤」这一主张提供了直接佐证。
""",
    "03_experiment_data.md": """# 实验数据表
| 指标 | 数值 |
| --- | --- |
| 文本块数 | 20 |
| 向量维度 | 1024 |
| 召回命中 | 5 |
| 余弦得分 | 0.88 |
本表是后续所有评估结论的原始数据来源。
""",
    "04_evaluation.md": """# 检索效果评估
本文评估 RAG 检索质量的指标与数值全部来自《实验数据表》。
其中向量维度 1024、召回命中 5 条、最高余弦得分 0.88 均直接引用该表，
不另行估算，也不引入表外数据。
""",
    "05_bm25_contrast.md": """# BM25 与向量检索之争
与《RAG 总览》主张「向量检索是关键」不同，本文认为在小型知识库上，
BM25 关键词检索比向量检索更可靠：它不需要嵌入模型，也没有冷启动延迟。
两种方案在小样本场景下给出了不同答案。
""",
}


def make_vault(name: str, docs: dict) -> Path:
    p = ROOT / name
    p.mkdir(parents=True, exist_ok=True)
    for rel, text in docs.items():
        (p / rel).write_text(text, encoding="utf-8")
    return p


def api(method: str, path: str, *, token: str, **kw):
    with httpx.Client(trust_env=False, timeout=180.0) as c:
        return c.request(method, BASE + path, headers={"X-KB-Local-Token": token}, **kw)


def wait_task(task_id: str, token: str, timeout_s: int = 300) -> dict:
    deadline = time.time() + timeout_s
    last = None
    while time.time() < deadline:
        r = api("GET", f"/api/v1/tasks/{task_id}", token=token)
        row = r.json().get("data") or {}
        last = row
        if row.get("status") in ("completed", "failed", "cancelled"):
            return row
        # 后端有 60/min 滑动窗口限流（/progress 豁免、/tasks/{id} 不豁免），
        # 轮询间隔必须 >1s，否则长任务会被自己的探活请求打出 429。
        time.sleep(4.0)
    return {"status": "timeout", "last": last}


def main() -> int:
    with httpx.Client(trust_env=False, timeout=10.0) as c:
        boot = c.get(BASE + "/internal/bootstrap")
    check(boot.status_code == 200, "bootstrap 可取本地 token", boot.status_code)
    token = boot.json()["token"]

    # 防串进程：若 3800 上残留旧后端，Runner 版本会是 1，测试结果全是假的。
    with httpx.Client(trust_env=False, timeout=10.0) as c:
        health = c.get(BASE + "/internal/task-health").json()
    g_runner = next((r for r in health.get("runners", []) if r.get("type") == "graph"), {})
    check(g_runner.get("version") == 2,
          "连到的是阶段4新后端（graph runner version=2）", g_runner)
    if g_runner.get("version") != 2:
        print("=== FAILS ===", FAILS)
        return 1

    # ── 纯领域：GRF005 与别名归一化 ──────────────────────────────────────
    from know_rag.graph import GraphExtractionError, RelationExtractService, normalize_relation_type
    from know_rag.graph.enums import RELATION_TYPES

    check(normalize_relation_type("引用") == "cites", "别名归一化 中文→cites")
    check(normalize_relation_type("CITES") == "cites", "别名归一化 大写→cites")
    check(normalize_relation_type("火星关系") is None, "词表外类型不直接入库")
    bad = RelationExtractService(
        find_similar=lambda *_a, **_k: (_ for _ in ()).throw(RuntimeError("ollama down")),
        llm_chat=lambda *_a, **_k: None,
        get_doc=lambda _d: {"id": _d, "name": _d, "text": "x"},
    )
    try:
        bad.build_candidate_pairs([{"id": "a"}, {"id": "b"}], 5, 0.3, 10)
        check(False, "向量召回全失败必须抛 GRF005")
    except GraphExtractionError as exc:
        check(exc.code == "GRF005", "向量召回全失败必须抛 GRF005", exc.message)
    judged = RelationExtractService(
        find_similar=lambda *_a, **_k: [],
        llm_chat=lambda *_a, **_k: '{"relationType":"引用","confidence":0.9,"description":"A 引用了 B"}',
        get_doc=lambda d: {"id": d, "name": d, "text": "正文内容"},
    )
    j = judged.parse_llm_response('```json\n{"relationType":"数据","confidence":0.8}\n```')
    check(j is not None and j.relation_type == "数据", "LLM JSON 代码块可解析")
    from know_rag.graph import CandidatePair
    llm_down = RelationExtractService(
        find_similar=lambda *_a, **_k: [],
        llm_chat=lambda *_a, **_k: None,
        get_doc=lambda d: {"id": d, "name": d, "text": "真实正文"},
    )
    out = llm_down.judge_pair(CandidatePair("a", "b", 0.9), 0.5, "t-1")
    check(out.edge is None and out.reason == "llm_unavailable",
          "LLM 不可用时如实跳过且不伪造边", out.reason)

    # ── 真实 LLM 结构化调用（证明 /api/chat + format=json 真的可用）────────
    from know_rag.api.v1 import _ollama_chat_json
    raw = _ollama_chat_json(
        "只输出 JSON。", '输出 {"relationType":"cites","confidence":0.9,"description":"测试"}')
    check(isinstance(raw, str) and "relationType" in raw, "本机 LLM /api/chat 真实返回结构化 JSON",
          (raw or "")[:160])

    # ── 真实知识库 ────────────────────────────────────────────────────────
    vault = make_vault("_stage4_graph_vault", DOCS)
    r = api("POST", "/api/v1/knowledge-bases", token=token,
            json={"name": "阶段4图谱验证", "description": "两阶段真实关系抽取",
                  "sourcePath": str(vault).replace("\\", "/")})
    kb = r.json().get("data") or {}
    kb_id = kb.get("id")
    check(bool(kb_id), "真实创建知识库", kb)
    if not kb_id:
        return 1

    # 快照降级：尚未跑 AI 抽取时必须如实标注，不能冒充 8 类语义关系
    g0 = api("GET", f"/api/v1/knowledge-bases/{kb_id}/graph", token=token).json()["data"]
    check(g0["meta"]["edgeSource"] == "snapshot" and g0["meta"]["degraded"] is True,
          "未抽取时快照诚实标注 degraded", g0["meta"])

    r = api("POST", f"/api/v1/knowledge-bases/{kb_id}/graph", token=token,
            json={"fullRebuild": True, "topM": 4, "simThreshold": 0.2,
                  "minConfidence": 0.35, "maxPairs": 8, "maxChars": 1200})
    body = r.json()
    check(body.get("code") == "OK" and bool((body.get("data") or {}).get("taskId")),
          "POST graph 返回真实 taskId", body.get("data"))
    task_id = (body.get("data") or {}).get("taskId")
    if not task_id:
        return 1
    detail("estimatedPairs", (body.get("data") or {}).get("estimatedPairs"))

    # GRB002：同一 KB 已有活跃 graph 任务时不得重复发起
    dup = api("POST", f"/api/v1/knowledge-bases/{kb_id}/graph", token=token, json={})
    check(dup.status_code == 409 and dup.json().get("code") == "GRB002",
          "重复发起被 GRB002 挡住", dup.status_code)

    row = wait_task(task_id, token)
    detail("graph task", {"status": row.get("status"), "errorCode": row.get("errorCode"),
                          "processed": row.get("processed"), "total": row.get("total")})
    result = row.get("result") or {}
    detail("graph result", result.get("extra") or result)
    check(row.get("status") == "completed", "graph 任务真实完成", row.get("status"))
    check(result.get("errorCode") in (None, ""), "未出现 GRF005/GRF002 失败",
          result.get("errorCode") or result.get("errorMessage"))

    extra = result.get("extra") or {}
    check((extra.get("phase1") or {}).get("candidatePairs", 0) > 0,
          "Phase1 真实向量召回产出候选对", extra.get("phase1"))
    check(bool(extra.get("phase2")), "Phase2 真实 LLM 判定计数非空", extra.get("phase2"))
    check(extra.get("edgesPersisted", 0) > 0, "AI 判定边真实落库", extra.get("edgesPersisted"))
    check(extra.get("degraded") is False, "成本截断不被误标成 AI 服务降级", extra.get("degraded"))
    check(extra.get("truncatedByMaxPairs") is True, "maxPairs 成本截断被单独如实记账",
          extra.get("truncatedByMaxPairs"))

    g = api("GET", f"/api/v1/knowledge-bases/{kb_id}/graph", token=token).json()["data"]
    detail("graph edges", [{"t": e["relationType"], "o": e["origin"], "c": e["confidence"],
                            "d": e["relationDesc"][:28]} for e in g["edges"][:10]])
    check(g["meta"]["edgeSource"] == "persisted", "读取的是持久化边而非快照", g["meta"]["edgeSource"])
    ai = [e for e in g["edges"] if e.get("origin") == "ai"]
    check(len(ai) > 0, "图谱返回 origin=ai 的边", len(ai))
    check(all(e["relationType"] in RELATION_TYPES for e in ai),
          "所有 AI 关系类型都在 8 类受控词表内",
          sorted({e["relationType"] for e in ai}))
    check(all(0 <= e["confidence"] <= 1 for e in ai), "置信度落在 0~1")
    check(all(e.get("sourceTaskId") == task_id for e in ai), "边带真实来源任务 id")
    check(all(e.get("relationDesc") for e in ai), "边带 LLM 给出的关系依据描述")
    check(len({e["relationType"] for e in ai}) >= 2, "判定出多种关系类型（非全兜底 related）",
          sorted({e["relationType"] for e in ai}))
    check(any(".md" in e["relationDesc"] for e in ai),
          "LLM 关系依据引用真实文件名（非「文档A/文档B」占位）",
          [e["relationDesc"] for e in ai[:3]])

    # ── PATCH 手工增边 / 校验 / 删除 ──────────────────────────────────────
    ids = [n["id"] for n in g["nodes"]]
    check(len(ids) >= 2, "节点来自真实文件", len(ids))
    add = api("PATCH", f"/api/v1/knowledge-bases/{kb_id}/graph/edges", token=token,
              json={"edges": [{"source": ids[0], "target": ids[1],
                               "relationType": "prerequisite", "relationDesc": "手工标注的前置关系",
                               "confidence": 0.95}]}).json()
    check(add.get("code") == "OK" and (add.get("data") or {}).get("added") == 1,
          "PATCH 真实新增手工边", add.get("data"))
    g2 = api("GET", f"/api/v1/knowledge-bases/{kb_id}/graph", token=token).json()["data"]
    manual = [e for e in g2["edges"] if e.get("origin") == "manual"]
    check(len(manual) == 1 and manual[0]["isDirected"] is True,
          "手工边入库且前置关系为有向", manual)
    if manual:
        dele = api("DELETE", f"/api/v1/knowledge-bases/{kb_id}/graph/edges/{manual[0]['id']}",
                   token=token)
        check(dele.json().get("data", {}).get("deleted") is True, "DELETE 真实删除边")
        g3 = api("GET", f"/api/v1/knowledge-bases/{kb_id}/graph", token=token).json()["data"]
        check(all(e.get("origin") != "manual" for e in g3["edges"]), "删除后图谱不再出现该边")

    # TS 设计契约 {operations:[add|update|delete]} 也要真实生效
    op_add = api("PATCH", f"/api/v1/knowledge-bases/{kb_id}/graph/edges", token=token,
                 json={"operations": [{"op": "add", "source": ids[0], "target": ids[1],
                                       "relationType": "cites", "relationDesc": "operations 契约新增",
                                       "confidence": 0.9}]}).json()
    op_id = ((op_add.get("data") or {}).get("ids") or [None])[0]
    check(bool(op_id), "operations.add 真实落库", op_add.get("data"))
    if op_id:
        upd = api("PATCH", f"/api/v1/knowledge-bases/{kb_id}/graph/edges", token=token,
                  json={"operations": [{"op": "update", "edgeId": op_id,
                                         "relationType": "contrasts", "confidence": 0.66,
                                         "relationDesc": "改为对比关系"}]}).json()
        check((upd.get("data") or {}).get("updated") == 1, "operations.update 真实改边",
              upd.get("data"))
        g4 = api("GET", f"/api/v1/knowledge-bases/{kb_id}/graph", token=token).json()["data"]
        changed = [e for e in g4["edges"] if e["id"] == op_id]
        check(bool(changed) and changed[0]["relationType"] == "contrasts"
              and changed[0]["isDirected"] is False and abs(changed[0]["confidence"] - 0.66) < 1e-6,
              "改边后类型/方向性/置信度真实更新", changed)
        dele2 = api("PATCH", f"/api/v1/knowledge-bases/{kb_id}/graph/edges", token=token,
                    json={"operations": [{"op": "delete", "edgeId": op_id}]}).json()
        check((dele2.get("data") or {}).get("deleted") == 1, "operations.delete 真实删边",
              dele2.get("data"))

    selfloop = api("PATCH", f"/api/v1/knowledge-bases/{kb_id}/graph/edges", token=token,
                   json={"edges": [{"source": ids[0], "target": ids[0],
                                    "relationType": "related"}]})
    check(selfloop.status_code == 400 and selfloop.json().get("code") == "GRP002",
          "自环被 GRP002 拒绝", selfloop.status_code)
    bad_type = api("PATCH", f"/api/v1/knowledge-bases/{kb_id}/graph/edges", token=token,
                   json={"edges": [{"source": ids[0], "target": ids[1],
                                    "relationType": "不存在的类型"}]})
    check(bad_type.status_code == 400 and bad_type.json().get("code") == "GRB005",
          "非法关系类型被 GRB005 拒绝", bad_type.status_code)
    bad_param = api("POST", f"/api/v1/knowledge-bases/{kb_id}/graph", token=token,
                    json={"topM": 999})
    check(bad_param.status_code == 400 and bad_param.json().get("code") == "GRP003",
          "越界参数被 GRP003 拒绝", bad_param.status_code)

    # ── 导出四种格式 ──────────────────────────────────────────────────────
    for fmt, marker in (("json", b'"edges"'), ("csv", b'relation_type'),
                        ("graphml", b'<graphml'), ("dot", b'digraph')):
        rr = api("GET", f"/api/v1/knowledge-bases/{kb_id}/graph/export", token=token,
                 params={"format": fmt})
        check(rr.status_code == 200 and marker in rr.content,
              f"导出 {fmt} 返回真实内容", rr.status_code)
    bad_fmt = api("GET", f"/api/v1/knowledge-bases/{kb_id}/graph/export", token=token,
                  params={"format": "docx"})
    check(bad_fmt.status_code == 400 and bad_fmt.json().get("code") == "GRP001",
          "未知导出格式被 GRP001 拒绝")

    print("=== FAILS ===", FAILS)
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
