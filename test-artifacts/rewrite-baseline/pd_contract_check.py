"""真实后端契约校验：/personal-distill/scan → distill → import。

不是 mock：直接打本机 uvicorn(know_rag.api.main:app)，
用磁盘上真实存在的 AI 工具记忆文件走完整链路，并校验每一步的真值。
"""
from __future__ import annotations

import json
import sys
import time
import urllib.request
from pathlib import Path

BASE = "http://127.0.0.1:3801/api/v1"
ROOT = Path(__file__).resolve().parents[2]
TOKEN = (ROOT / "kb-data" / ".local_token").read_text(encoding="utf-8").strip()
SOURCES = [".workbuddy", ".qoder", ".qoder-cn", ".trae", ".openclaw", ".mimocode"]


def get(path: str, timeout: int = 30) -> tuple[int, dict]:
    req = urllib.request.Request(BASE + path, headers={"X-KB-Local-Token": TOKEN}, method="GET")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.status, json.loads(resp.read().decode("utf-8"))


def post(path: str, payload: dict, timeout: int = 90) -> tuple[int, dict]:
    req = urllib.request.Request(
        BASE + path,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json", "X-KB-Local-Token": TOKEN},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.status, json.loads(resp.read().decode("utf-8"))


def main() -> int:
    ok = True

    def check(cond: bool, label: str, detail: str = "") -> None:
        nonlocal ok
        print(("PASS " if cond else "FAIL ") + label + (" :: " + detail if detail else ""))
        if not cond:
            ok = False

    st, scan = post("/personal-distill/scan", {"sources": SOURCES})
    data = scan.get("data", {})
    statuses, files = data.get("sources", []), data.get("files", [])
    check(st == 200 and scan.get("code") == "OK", "scan 返回 OK", f"http={st}")
    check(len(statuses) == len(SOURCES), "scan 返回全部来源真实存在状态",
          str([(s["name"], s["exists"]) for s in statuses]))
    check(any(s["exists"] is False for s in statuses), "不存在的来源被如实标为 exists=false")
    check(len(files) > 0, "scan 返回真实候选文件", f"count={len(files)}")
    check(all(Path(f["absPath"]).is_file() for f in files[:10]), "候选 absPath 真实存在于磁盘")
    check(all(f["source"] in SOURCES for f in files), "每个候选都标注真实来源名")
    check(bool(data.get("policy", {}).get("note")), "scan 返回真实扫描边界说明")

    picked = [f["absPath"] for f in files[:3]]
    st, draft = post("/personal-distill/distill", {"files": picked})
    d = draft.get("data", {})
    check(st == 200 and d.get("sourceCount") == 3, "distill 只读取所选的 3 个真实文件",
          f"sourceCount={d.get('sourceCount')} failed={d.get('failedCount')}")
    check("原文 · 过程与经历记录" in d.get("markdown", ""), "distill 保留真实原文区块")
    check(d.get("generatedBy") in ("ollama-summary+raw-extract", "raw-extract-only"),
          "distill 明确标注生成方式", str(d.get("generatedBy")))
    md = d.get("markdown", "")
    check(len(md) > 200, "蒸馏稿非空", f"chars={len(md)}")

    st, bad = post("/personal-distill/distill", {"files": ["C:/Windows/win.ini"]})
    check(bad.get("code") == "PDB003", "越界路径被真实拒绝（不读本机任意文件）",
          str(bad.get("message"))[:120])

    _, kbs = get("/knowledge-bases")
    writable = next((k for k in kbs.get("data", []) if not k.get("isReadonly")), None)
    check(writable is not None, "存在可写样方（沉淀写入前置条件）",
          str([(k.get("id"), k.get("isReadonly")) for k in kbs.get("data", [])[:5]]))
    kb_id = writable["id"] if writable else 1
    title = "契约自检-临时沉淀-" + str(int(time.time()))

    st, imp = post("/personal-distill/import", {
        "markdown": md, "files": picked, "title": title, "kbId": kb_id,
    })
    r = imp.get("data", {})
    check(st == 200 and r.get("action") in ("created", "merged", "skipped"),
          "import 返回真实处置动作", str(r.get("action")))
    check(bool(r.get("verifiedOnDisk")), "import 写盘后重新扫描确认", str(r.get("relPath")))
    check(r.get("meta", {}).get("provenance", {}).get("sourceCount") == 3,
          "meta 溯源来自真实所选文件", json.dumps(r.get("meta", {}).get("provenance", {}), ensure_ascii=False))
    check(bool(r.get("meta", {}).get("confidence", {}).get("definition")),
          "置信度自带口径说明，不是模型主观分")
    # 通过后端文档清单二次确认（后端会真实扫描磁盘），不猜 vault 目录名。
    _, doc_list = get("/knowledge-bases/%s/documents" % kb_id)
    docs = doc_list.get("data", [])
    hit = next((d for d in docs if d.get("relPath") == r.get("relPath")), None)
    check(hit is not None, "后端文档清单中真实出现沉淀文档", str(r.get("relPath")))

    # 清理本脚本自己创建的那一份，不污染真实知识库
    cleaned = 0
    for f in (ROOT / "kb-data").glob("*/distill/%s.md" % title):
        f.unlink()
        cleaned += 1
    print("CLEANED %d file(s) created by this check" % cleaned)

    print("PD_CONTRACT_" + ("PASS" if ok else "FAIL"))
    return 0 if ok else 2


if __name__ == "__main__":
    sys.exit(main())
