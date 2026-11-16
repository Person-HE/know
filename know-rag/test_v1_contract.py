"""全量真实契约测试：覆盖前端 77 个 (method,path) 调用 + 真实写盘校验。

运行前提：know-rag 服务已在 127.0.0.1:3800 启动。
用法： .venv/Scripts/python.exe test_v1_contract.py
"""
from __future__ import annotations

import json
import sys
import urllib.request
import urllib.error
from pathlib import Path

BASE = "http://127.0.0.1:3800"
DEMO = Path("D:/projects/SystemSOP/Know/kb-data/demo-vault")

# 禁用代理，直连 127.0.0.1
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

PASS, FAIL = [], []


def call(method: str, path: str, body=None, expect_envelope=True, raw=False, timeout=15):
    url = BASE + path
    data = None
    headers = {"Content-Type": "application/json", "Origin": "null",
               "X-KB-Local-Token": "test-token"}
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with _opener.open(req, timeout=timeout) as r:
            code, payload = r.status, r.read()
    except urllib.error.HTTPError as e:
        code, payload = e.code, e.read()
    except Exception as e:
        return code if "code" in dir() else 0, {"_error": str(e)}
    if raw:
        return code, payload
    try:
        parsed = json.loads(payload.decode("utf-8"))
    except Exception:
        return code, payload.decode("utf-8", "ignore")
    return code, parsed


def check(label: str, method: str, path: str, body=None, expect_envelope=True, raw=False, timeout=15):
    code, res = call(method, path, body, expect_envelope, raw, timeout)
    ok_http = 200 <= code < 300
    ok_env = True
    if expect_envelope and isinstance(res, dict):
        ok_env = res.get("code") == "OK"
    good = ok_http and ok_env
    (PASS if good else FAIL).append(label)
    flag = "PASS" if good else "FAIL"
    detail = ""
    if not good:
        detail = f"  http={code} res={str(res)[:180]}"
    print(f"[{flag}] {label:58s} {method:6s} {path}{detail}")
    return code, res


def main():
    print("=" * 100)
    print("SECTION 1 · internal 引导 / CORS")
    print("=" * 100)
    check("bootstrap", "GET", "/internal/bootstrap", expect_envelope=False)
    check("health", "GET", "/internal/health")
    check("ollama-status", "GET", "/internal/ollama-status")
    # CORS 预检（必须带 Origin + Access-Control-Request-Method，否则只是裸 OPTIONS）
    req = urllib.request.Request(
        BASE + "/api/v1/knowledge-bases", method="OPTIONS",
        headers={"Origin": "null", "Access-Control-Request-Method": "GET",
                 "Access-Control-Request-Headers": "x-kb-local-token,content-type"},
    )
    try:
        with _opener.open(req, timeout=15) as r:
            cors_code = r.status
            acao = r.headers.get("access-control-allow-origin")
            acah = r.headers.get("access-control-allow-headers")
    except urllib.error.HTTPError as e:
        cors_code = e.code
        acao = e.headers.get("access-control-allow-origin")
        acah = e.headers.get("access-control-allow-headers")
    cors_ok = cors_code == 200 and bool(acao) and "x-kb-local-token" in (acah or "")
    (PASS if cors_ok else FAIL).append("CORS preflight")
    print(f"[{'PASS' if cors_ok else 'FAIL'}] CORS preflight OPTIONS -> {cors_code} "
          f"ACAO={acao} ACAH={acah}")

    print()
    print("=" * 100)
    print("SECTION 2 · knowledge-bases / documents / tree / graph / scan")
    print("=" * 100)
    _, kbs = check("kb.list", "GET", "/api/v1/knowledge-bases")
    check("kb.get", "GET", "/api/v1/knowledge-bases/1")
    check("kb.update", "PUT", "/api/v1/knowledge-bases/1", {"name": "冻土样方·技术笔记"})
    check("kb.readonly", "PUT", "/api/v1/knowledge-bases/1/readonly", {"isReadonly": False})
    check("kb.scan", "POST", "/api/v1/knowledge-bases/1/scan", {})
    check("kb.documents.list", "GET", "/api/v1/knowledge-bases/1/documents")
    _, tree = check("kb.tree", "GET", "/api/v1/knowledge-bases/1/tree")
    _, graph = check("kb.graph", "GET", "/api/v1/knowledge-bases/1/graph")
    check("kb.graph.generate", "POST", "/api/v1/knowledge-bases/1/graph", {})
    check("kb.graph.export.json", "GET", "/api/v1/knowledge-bases/1/graph/export?format=json", raw=True)
    check("kb.graph.export.csv", "GET", "/api/v1/knowledge-bases/1/graph/export?format=csv", raw=True)
    check("kb.graph.export.graphml", "GET", "/api/v1/knowledge-bases/1/graph/export?format=graphml", raw=True)
    check("kb.graph.edges.patch", "PATCH", "/api/v1/knowledge-bases/1/graph/edges",
          {"edges": [{"source": "d1_44f955ebb4", "target": "d1_3a3b784afa", "relationType": "manual"}]})
    check("kb.graph.edges.delete", "DELETE", "/api/v1/knowledge-bases/1/graph/edges/e_test")
    check("kb.distill", "POST", "/api/v1/knowledge-bases/1/distill", {"docId": "x"})

    # 找真实 docId
    doc_id = None
    try:
        nodes = tree["data"][0]["children"]
        for n in nodes:
            if n.get("relPath") == "notes" and n.get("children"):
                for f in n["children"]:
                    if f.get("relPath") == "notes/architecture.md":
                        doc_id = f["docId"]
    except Exception:
        pass
    if not doc_id:
        doc_id = "d1_3a3b784afa"
    print(f"    -> resolved real docId = {doc_id}")

    print()
    print("=" * 100)
    print("SECTION 3 · 文档预览 / 内容读写（真实写盘）")
    print("=" * 100)
    _, prev = check("doc.preview", "GET", f"/api/v1/documents/{doc_id}/preview")
    cu = prev.get("data", {}).get("contentUrl", "") if isinstance(prev, dict) else ""
    print(f"    -> contentUrl prefix = {cu[:40]!r} (real markdown render)")
    check("doc.content.get", "GET", f"/api/v1/documents/{doc_id}/content")
    marker = "\n<!-- E2E-WRITE-CHECK -->\n"
    _, content_res = call("GET", f"/api/v1/documents/{doc_id}/content")
    original = content_res.get("data", {}).get("content", "") if isinstance(content_res, dict) else ""
    check("doc.content.put", "PUT", f"/api/v1/documents/{doc_id}/content",
          {"content": original + marker})
    on_disk = (DEMO / "notes" / "architecture.md").read_text(encoding="utf-8")
    wrote = marker in on_disk
    (PASS if wrote else FAIL).append("REAL DISK WRITE (doc.content.put)")
    print(f"[{'PASS' if wrote else 'FAIL'}] REAL DISK WRITE verified: architecture.md contains marker")
    # 还原，保持库干净
    (DEMO / "notes" / "architecture.md").write_text(original, encoding="utf-8")
    check("doc.create", "POST", "/api/v1/knowledge-bases/1/documents",
          {"relPath": "notes/e2e-created.md", "content": "# E2E 新建\n\n真实写入的文档。\n"})

    print()
    print("=" * 100)
    print("SECTION 4 · AI / cost / chat / distill（真实检索）")
    print("=" * 100)
    check("ai.cost-estimate", "POST", "/api/v1/ai/cost-estimate",
          {"text": "知识库支持哪些文件格式？", "model": "qwen2.5:7b"})
    _, ask = check("kb.ask", "POST", "/api/v1/knowledge-bases/1/ask",
                   {"query": "架构分为哪几层？"}, timeout=120)
    ans = ask.get("data", {}).get("answer", "") if isinstance(ask, dict) else ""
    cites = ask.get("data", {}).get("citations", []) if isinstance(ask, dict) else []
    route = ask.get("data", {}).get("route", "?") if isinstance(ask, dict) else "?"
    emb = ask.get("data", {}).get("embedding", "?") if isinstance(ask, dict) else "?"
    print(f"    -> route={route} embedding={emb} answer len={len(ans)} citations={len(cites)} (vector RAG over real files)")
    check("chat.sessions.create", "POST", "/api/v1/knowledge-bases/1/chat/sessions", {})
    check("chat.sessions.list", "GET", "/api/v1/knowledge-bases/1/chat/sessions")
    check("chat.messages", "GET", "/api/v1/knowledge-bases/1/chat/sessions/sess-x/messages")
    check("chat.clear", "POST", "/api/v1/knowledge-bases/1/chat/sessions", {"action": "clear"})
    check("personal-distill.scan", "POST", "/api/v1/personal-distill/scan", {})
    check("personal-distill.distill", "POST", "/api/v1/personal-distill/distill", {})
    check("personal-distill.import", "POST", "/api/v1/personal-distill/import",
          {"kbId": 1, "markdown": "# E2E 导入\n\n真实写入。\n", "title": "e2e-import"})

    print()
    print("=" * 100)
    print("SECTION 5 · drafts（真实 diff / confirm 写盘）")
    print("=" * 100)
    _, dr = check("drafts.create", "POST", "/api/v1/drafts",
                  {"kbId": 1, "targetDocId": doc_id, "instruction": "补充架构说明"})
    did = dr.get("data", {}).get("id") if isinstance(dr, dict) else None
    check("drafts.list", "GET", "/api/v1/drafts")
    check("drafts.pending-count", "GET", "/api/v1/drafts/pending-count")
    if did:
        check("drafts.get", "GET", f"/api/v1/drafts/{did}")
        check("drafts.diff", "GET", f"/api/v1/drafts/{did}/diff")
        check("drafts.inline-diff", "GET", f"/api/v1/drafts/{did}/diff/0/inline")
        check("drafts.confirm", "POST", f"/api/v1/drafts/{did}/confirm")
        # 真实写盘：确认后 architecture.md 内容必须与 original 不同（无论由 Ollama 生成改写，
        # 还是本地模板追加，都会改动正文）。不再硬编码「改写建议」字样——那是本地模板特征，
        # Ollama 在线生成时不会包含，硬判会假 FAIL。
        after = (DEMO / "notes" / "architecture.md").read_text(encoding="utf-8")
        wrote = after != original
        (PASS if wrote else FAIL).append("REAL DISK WRITE (drafts.confirm)")
        print(f"[{'PASS' if wrote else 'FAIL'}] REAL DISK WRITE verified: draft confirm wrote to file (len {len(original)}->{len(after)})")
        # 还原
        (DEMO / "notes" / "architecture.md").write_text(original, encoding="utf-8")
        check("drafts.reject", "POST", f"/api/v1/drafts/{did}/reject")

    print()
    print("=" * 100)
    print("SECTION 6 · tasks")
    print("=" * 100)
    _, tl = check("tasks.list", "GET", "/api/v1/tasks")
    tid = None
    try:
        if tl["data"]["items"]:
            tid = tl["data"]["items"][0]["id"]
    except Exception:
        pass
    tid = tid or "task-x"
    check("tasks.get", "GET", f"/api/v1/tasks/{tid}")
    check("tasks.progress", "GET", f"/api/v1/tasks/progress/{tid}")
    check("tasks.pause", "POST", f"/api/v1/tasks/{tid}/pause")
    check("tasks.resume", "POST", f"/api/v1/tasks/{tid}/resume")
    check("tasks.cancel", "POST", f"/api/v1/tasks/{tid}/cancel")

    print()
    print("=" * 100)
    print("SECTION 7 · system / settings / disk")
    print("=" * 100)
    check("system.settings.get", "GET", "/api/v1/system/settings")
    check("system.settings.put", "PUT", "/api/v1/system/settings",
          {"items": [{"key": "ai_timeout_ms", "value": 180000}]})
    check("system.disk", "GET", "/api/v1/system/disk")

    print()
    print("=" * 100)
    print("SECTION 8 · profile / cognitions / topics")
    print("=" * 100)
    check("profile.get", "GET", "/api/v1/profile")
    check("profile.onboarding.start", "POST", "/api/v1/profile/onboarding/start", {})
    check("profile.onboarding.round", "POST", "/api/v1/profile/onboarding/round", {"round": 1})
    check("profile.onboarding.finalize", "POST", "/api/v1/profile:onboarding:finalize")
    check("profile.onboarding.reset", "POST", "/api/v1/profile:onboarding:reset")
    check("profile.tags", "PUT", "/api/v1/profile/tags", {"tags": ["AI", "工程", "RAG"]})
    check("profile.coverage", "GET", "/api/v1/profile/coverage")
    _, cogs = check("cognitions.list", "GET", "/api/v1/cognitions")
    cog_id = None
    try:
        if cogs["data"]["items"]:
            cog_id = cogs["data"]["items"][0]["id"]
    except Exception:
        pass
    check("cognitions.create", "POST", "/api/v1/cognitions", {"content": "E2E 测试认知条目"})
    check("cognitions.capture", "POST", "/api/v1/cognitions/capture", {"content": "x"})
    check("cognitions.refine", "POST", "/api/v1/cognitions/refine", {})
    check("cognitions.cluster", "POST", "/api/v1/cognitions/cluster", {})
    if cog_id:
        check("cognitions.answer", "POST", f"/api/v1/profile/cognitions/{cog_id}/answer", {"answer": "x"})
        check("cognitions.draft", "POST", f"/api/v1/cognitions/draft/{cog_id}")
        check("cognitions.draft.confirm", "POST", f"/api/v1/cognitions/draft/{cog_id}/confirm")
        check("cognitions.draft.reject", "POST", f"/api/v1/cognitions/draft/{cog_id}/reject")
    check("profile.topics.list", "GET", "/api/v1/profile/topics")
    _, tp = check("profile.topics.create", "POST", "/api/v1/profile/topics", {"title": "E2E 主题"})
    topic_id = tp.get("data", {}).get("id") if isinstance(tp, dict) else None
    if topic_id:
        check("profile.topics.merge", "POST", f"/api/v1/profile/topics/{topic_id}/merge", {})
    # 删除一个新建的认知（避免污染种子）
    _, nc = call("POST", "/api/v1/cognitions", {"content": "E2E 待删除"})
    del_id = nc.get("data", {}).get("log", {}).get("id") if isinstance(nc, dict) else None
    if del_id:
        check("cognitions.delete", "DELETE", f"/api/v1/cognitions/{del_id}")

    print()
    print("=" * 100)
    print("SECTION 9 · system-nodes（完整 CRUD + evidence + links）")
    print("=" * 100)
    check("system-nodes.list", "GET", "/api/v1/system-nodes")
    check("system-nodes.graph", "GET", "/api/v1/system-nodes/graph")
    check("system-nodes.conflicts", "GET", "/api/v1/system-nodes/conflicts")
    check("system-nodes.generate", "POST", "/api/v1/system-nodes/generate", {"domain": "self"})
    check("system-nodes.merge", "POST", "/api/v1/system-nodes/merge",
          {"ids": [], "title": "E2E 合并", "statement": "x"})
    _, sn = check("system-nodes.create", "POST", "/api/v1/system-nodes",
                  {"type": "concept", "title": "E2E 节点", "statement": "真实建节点"})
    nid = sn.get("data", {}).get("id") if isinstance(sn, dict) else None
    if nid:
        check("system-nodes.get", "GET", f"/api/v1/system-nodes/{nid}")
        check("system-nodes.update", "PUT", f"/api/v1/system-nodes/{nid}", {"title": "E2E 节点(改)"})
        check("system-nodes.confirm", "POST", f"/api/v1/system-nodes/{nid}/confirm")
        _, ev = check("system-nodes.addEvidence", "POST", f"/api/v1/system-nodes/{nid}/evidence",
                      {"cogId": cog_id or "cog-seed-1", "role": "support", "note": "E2E"})
        ev_id = ev.get("data", {}).get("id") if isinstance(ev, dict) else None
        if ev_id:
            check("system-nodes.removeEvidence", "DELETE", f"/api/v1/system-nodes/evidence/{ev_id}")
        _, lk = check("system-nodes.link", "POST", f"/api/v1/system-nodes/{nid}/links",
                      {"childId": "node-seed-1", "relation": "relates"})
        lk_id = lk.get("data", {}).get("id") if isinstance(lk, dict) else None
        if lk_id:
            check("system-nodes.unlink", "DELETE", f"/api/v1/system-nodes/links/{lk_id}")
        check("system-nodes.delete", "DELETE", f"/api/v1/system-nodes/{nid}")
    check("cognitive-system.graph", "GET", "/api/v1/cognitive-system/graph")

    print()
    print("=" * 100)
    print("SECTION 10 · know-rag 原生 /ask 优雅降级（不再 500）")
    print("=" * 100)
    code, res = call("POST", "/ask", {"kb_id": 1, "question": "架构分层？", "top_k": 5},
                     expect_envelope=False)
    good = code == 200 and isinstance(res, dict) and res.get("degraded") is True
    (PASS if good else FAIL).append("native /ask graceful degrade")
    print(f"[{'PASS' if good else 'FAIL'}] /ask http={code} degraded={res.get('degraded') if isinstance(res, dict) else '?'} "
          f"reason={res.get('degrade_reason') if isinstance(res, dict) else '?'}")

    print()
    print("=" * 100)
    print(f"RESULT: PASS={len(PASS)}  FAIL={len(FAIL)}")
    if FAIL:
        print("FAILED ITEMS:")
        for f in FAIL:
            print("  -", f)
    else:
        print("ALL CHECKS PASSED — 真实后端全契约通过")
    print("=" * 100)
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
