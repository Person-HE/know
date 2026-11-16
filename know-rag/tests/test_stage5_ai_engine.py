"""阶段 5 真实回归：AI 引擎服务层 + 真实成本估算 + /ask 真实 tokenUsage。

前置：真实 uvicorn 后端 127.0.0.1:3800、Ollama 在线且 bge-m3 / qwen2.5:7b 已装。
所有 token 数都与本机 Ollama 端点返回的 prompt_eval_count 对账，
不接受任何 len//4 式的估算值。
"""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

import httpx

BASE = os.environ.get("KB_BASE", "http://127.0.0.1:3800")
OLLAMA = "http://127.0.0.1:11434"
ROOT = Path("D:/projects/SystemSOP/Know/kb-data")
FAILS: list[str] = []
TEXT = "检索增强生成 RAG 与向量检索"


def check(cond: bool, label: str, detail=None) -> None:
    print(("PASS" if cond else "FAIL"), label, "|",
          (json.dumps(detail, ensure_ascii=False)[:600] if not isinstance(detail, str)
           else detail[:600]) if detail is not None else "")
    if not cond:
        FAILS.append(label)


def api(method: str, path: str, *, token: str, timeout=180.0, **kw):
    with httpx.Client(trust_env=False, timeout=timeout) as c:
        return c.request(method, BASE + path, headers={"X-KB-Local-Token": token}, **kw)


def ollama_generate_eval_count(text: str) -> int:
    """直接向本机模型要真实 prompt_eval_count，作为后端结果的对账基准。"""
    with httpx.Client(trust_env=False, timeout=180.0) as c:
        r = c.post(OLLAMA + "/api/generate",
                   json={"model": "qwen2.5:7b", "prompt": text, "stream": False,
                         "options": {"num_predict": 1}})
    return int(r.json()["prompt_eval_count"])


def ollama_embed_eval_count(texts: list[str]) -> int:
    with httpx.Client(trust_env=False, timeout=120.0) as c:
        r = c.post(OLLAMA + "/api/embed", json={"model": "bge-m3", "input": texts})
    return int(r.json()["prompt_eval_count"])


def wait_task(task_id: str, token: str, timeout_s: int = 300) -> dict:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        row = (api("GET", f"/api/v1/tasks/{task_id}", token=token).json().get("data") or {})
        if row.get("status") in ("completed", "failed", "cancelled"):
            return row
        time.sleep(4.0)
    return {"status": "timeout"}


def main() -> int:
    with httpx.Client(trust_env=False, timeout=10.0) as c:
        token = c.get(BASE + "/internal/bootstrap").json()["token"]
    with httpx.Client(trust_env=False, timeout=10.0) as c:
        health = c.get(BASE + "/internal/task-health").json()
    check(next((r["version"] for r in health.get("runners", [])
                if r.get("type") == "graph"), None) == 2,
          "连到阶段4/5 新后端（graph runner v2）")

    # ── 领域层：单价表与重试语义 ─────────────────────────────────────────
    from know_rag.ai import ProviderService, RetryableError, compute_cost
    local = compute_cost(100, 50, "qwen2.5:7b")
    check(local["costUsd"] == 0.0 and local["pricing"]["provider"] == "local-ollama",
          "本地推理单价为 0 且标明依据", local["pricing"]["basis"])
    unknown = compute_cost(100, 50, "完全没听说的模型")
    check(unknown["costUsd"] is None, "未收录模型不编价格，costUsd=None", unknown["pricing"])
    prov = ProviderService()
    check(not isinstance(RetryableError("x"), ValueError), "可重试异常类型独立")
    check(prov.retry(lambda: 42, kind="chat") == 42, "retry 正常返回不额外调用")
    n = {"v": 0}

    def flaky():
        n["v"] += 1
        if n["v"] < 3:
            raise RetryableError("timeout")
        return "ok"

    check(prov.retry(flaky, kind="chat") == "ok" and n["v"] == 3,
          "retry 只对可重试异常退避重试", n)

    # ── /ai/cost-estimate：与模型真实分词对账 ────────────────────────────
    truth = ollama_generate_eval_count(TEXT)
    r = api("POST", "/api/v1/ai/cost-estimate", token=token,
            json={"text": TEXT, "taskType": "chat"}).json()
    d = r.get("data") or {}
    check(d.get("estimatedPromptTokens") == truth,
          "chat 估算 token 数 == 模型真实 prompt_eval_count",
          {"backend": d.get("estimatedPromptTokens"), "ollama": truth})
    check(d.get("estimateReliable") is True and "ollama" in d["tokenCount"]["method"],
          "标注了真实计数方法", d.get("tokenCount"))
    check(d.get("estimatedCompletionTokens") == 1200
          and "ctx_output_reserve" in (d.get("completionBasis") or ""),
          "完成 token 是配置化预算上界且标明口径", d.get("completionBasis"))
    check(d.get("costUsd") == 0.0 and d["pricing"]["inputUsdPer1MTokens"] == 0.0,
          "本地推理成本明细真实", d.get("costBreakdown"))
    check(d.get("providerConfig", {}).get("llmTimeoutMs") == 180000
          and d["providerConfig"]["embedBatchSize"] > 0,
          "超时/批量参数来自 config", d.get("providerConfig"))

    r2 = api("POST", "/api/v1/ai/cost-estimate", token=token,
             json={"text": TEXT, "taskType": "chat", "maxOutputTokens": 64}).json()["data"]
    check(r2["estimatedCompletionTokens"] == 64
          and r2["estimatedTotalTokens"] == truth + 64,
          "显式 maxOutputTokens 生效且总数自洽",
          {"p": r2["estimatedPromptTokens"], "c": r2["estimatedCompletionTokens"],
           "t": r2["estimatedTotalTokens"]})

    bad = api("POST", "/api/v1/ai/cost-estimate", token=token,
              json={"text": TEXT, "taskType": "不存在的类型"})
    check(bad.status_code == 400 and bad.json().get("code") == "SYSP004",
          "非法 taskType 被 SYSP004 拒绝", bad.status_code)

    # ── 真实分块 + embed token 计数 ──────────────────────────────────────
    vault = ROOT / "_stage4_graph_vault"
    kb = api("POST", "/api/v1/knowledge-bases", token=token,
             json={"name": "阶段5成本验证", "description": "真实分块与 token 计数",
                   "sourcePath": str(vault).replace("\\", "/")}).json()["data"]
    kb_id = kb["id"]
    embed_est = api("POST", "/api/v1/ai/cost-estimate", token=token,
                    json={"text": "", "taskType": "embed", "kbId": kb_id}).json()["data"]
    chunks = embed_est.get("chunks") or {}
    check(chunks.get("chunkCount", 0) > 0, "embed 估算给出真实分块数", chunks)
    check(chunks.get("tokenTotal", 0) > 0 and chunks.get("tokenCountAvailable") is True,
          "分块 token 总数由模型真实计数", chunks)
    check("/api/embed" in (embed_est.get("tokenCount") or {}).get("method", ""),
          "embed 计数走 /api/embed.prompt_eval_count", embed_est.get("tokenCount"))
    check(embed_est.get("estimatedCompletionTokens") == 0,
          "嵌入任务不虚构输出 token")

    # ── /ask：tokenUsage 来自真实生成的 eval_count ────────────────────────
    ask = api("POST", f"/api/v1/knowledge-bases/{kb_id}/ask", token=token,
              json={"query": "bge-m3 的向量维度是多少？"}).json()["data"]
    usage = ask.get("tokenUsage") or {}
    check(ask.get("route") == "vector", "/ask 仍走真实向量检索", ask.get("route"))
    check(usage.get("measured") is True and usage.get("promptTokens", 0) > 0
          and usage.get("completionTokens", 0) > 0,
          "/ask tokenUsage 是模型真实计数而非估算", usage)
    check(usage.get("totalTokens") == usage.get("promptTokens", 0) + usage.get("completionTokens", 0),
          "tokenUsage 自洽", usage)
    check("generate" in (usage.get("method") or ""), "标注了真实计数来源", usage.get("method"))

    # ── 阶段 4 回归：graph Runner 换真实 token 闸门后仍能完成 ─────────────
    g = api("POST", f"/api/v1/knowledge-bases/{kb_id}/graph", token=token,
            json={"fullRebuild": True, "topM": 3, "simThreshold": 0.2,
                  "minConfidence": 0.5, "maxPairs": 2, "maxChars": 1000})
    tid = (g.json().get("data") or {}).get("taskId")
    check(bool(tid), "graph 任务仍可创建", g.json().get("data"))
    if tid:
        row = wait_task(tid, token)
        check(row.get("status") == "completed",
              "阶段4 graph 任务在阶段5 改动后仍真实完成",
              {"status": row.get("status"), "error": row.get("errorCode")})

    print("=== FAILS ===", FAILS)
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
