"""认知内核「真机」冒烟：真实 Ollama qwen2.5:7b + 真实入口材料。

⚠ 与 test_cogkernel_e2e.py 的区别：
  - 那个是确定性夹具测试（FixtureEngine），验证代码路径与闸门；
  - 这个**不 mock 任何一层**，用真实模型产出，验证「真实输出能否通过严格 validator / 事件锚定铁律」。

真实入口（只读自动消费，绝不要求手工搬运）：
  输入 A 个人知识库 = E:/Users/LENOVO/Documents/06-经验沉淀/Know画像导出 等
  输入 B AI 工具会话记忆/记录蒸馏账本 = 同根 蒸馏账本/（trae/doubao/workbuddy/mimocode）
  辅助 = 6 个工具原始会话的行为信号
隔离纪律：产物（self_kb.db / kernel/*.json|md / 扫描缓存）全部写入
tempfile 临时目录，通过 KNOW_SELF_KB_DIR 覆盖；**只隔离产出，不隔离输入**。
绝不写用户真实 D:/projects/SystemSOP/Know/self-kb/，也绝不回写用户资料库。

运行：
    .venv/Scripts/python.exe tests/cogkernel_real_llm_smoke.py
退出码：0=全链路跑通 / 2=某阶段未达成（结果仍完整打印，负结果同样是资产）
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import time
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

# 环境变量必须在 Settings 构造之前设置
_TMP = tempfile.mkdtemp(prefix="ck-real-llm-")
os.environ["KNOW_SELF_KB_DIR"] = str(Path(_TMP) / "self-kb")
os.environ.setdefault("KNOW_CK_DISTILL_BATCH_CHARS", "6000")
os.environ.setdefault("KNOW_CK_DISTILL_MAX_BATCHES", "4")
# 真机 7b 模型需要更多次「按 validator 反馈重出」的机会；不改事件锚定铁律，
# 只给修复回路充足预算（config 允许 0~3）。
os.environ.setdefault("KNOW_SCHEMA_MAX_REPAIRS", "3")

from know_rag.ai.provider import ProviderService  # noqa: E402
from know_rag.chat.engine import ChatEngine, ChatEngineError  # noqa: E402
from know_rag.config import Settings  # noqa: E402
from know_rag.self import store as ck_store  # noqa: E402
from know_rag.self.service import CognitiveKernelService, context_block  # noqa: E402


def phase(name: str, fn):
    t = time.time()
    print(f"\n{'=' * 70}\n[{name}]")
    try:
        result = fn()
        print(f"[{name}] OK  ({time.time() - t:.2f}s)")
        return result
    except ChatEngineError as exc:
        print(f"[{name}] FAIL code={exc.code} message={exc.message}")
        print(f"[{name}] context={exc.context}")
        return {"__error__": {"code": exc.code, "message": exc.message}}
    except Exception as exc:  # noqa: BLE001
        print(f"[{name}] EXCEPTION {type(exc).__name__}: {exc}")
        traceback.print_exc()
        return {"__error__": {"code": type(exc).__name__, "message": str(exc)}}


def is_error(r) -> bool:
    return isinstance(r, dict) and "__error__" in r


def main() -> int:
    provider = ProviderService()
    chat_model = provider.config.chat_model
    models = provider.models()
    print("AI 后端:", provider.config.kind, "| chat_model =", chat_model)
    print("可用模型:", models[:12])
    if not provider.has_model(chat_model):
        print(f"真机前置条件不满足：{chat_model} 不可用（服务离线或模型不存在）")
        return 2
    print("临时产物目录:", _TMP)

    settings = Settings()
    print("self_kb_dir      =", settings.self_kb_dir)
    print("batch_chars      =", settings.ck_distill_batch_chars)
    print("max_batches      =", settings.ck_distill_max_batches)
    print("event_anchor_min =", settings.ck_event_anchor_min)
    print("schema_repairs   =", settings.schema_max_repairs)

    engine = ChatEngine()
    svc = CognitiveKernelService(engine, lambda: ck_store.ensure(settings), settings)

    # 1) 真实扫描（只读 6 个真实工具目录）
    scan = phase("scan", lambda: svc.scan())
    if is_error(scan):
        return 2
    src = scan.get("inputSources") or {}
    print("  recordCount =", scan["recordCount"],
          "| 真实入口：个人知识库", (src.get("byKind") or {}).get("record", "?"),
          "文件 / 蒸馏账本", (src.get("byKind") or {}).get("ledger", "?"),
          "文件 / 合计", src.get("personalFileCount", "?"),
          "文件，", round(src.get("personalBytes", 0) / 1024 / 1024, 2), "MB")
    for root in src.get("roots", []):
        print("    root:", root["path"], "exists=", root["exists"], "files=", root["files"])
    for tool, r in scan["tools"].items():
        print(f"  {tool:10s} hits={r['hits']:5d} signalFiles={r.get('signalFileCount', 0):5d} "
              f"tier={r['yieldTier']:8s} parseErrors={r['parseErrors']}")

    # 2) 真实蒸馏：限制材料规模，只跑少数批次
    distill = phase(
        "distill",
        lambda: svc.distill(max_record_files=20, max_session_files=18),
    )
    if is_error(distill):
        return 2
    print(json.dumps({k: v for k, v in distill.items()
                      if k not in ("byType", "materialFiles", "batchChars")},
                     ensure_ascii=False, indent=2))
    print("  batchChars（每批实际喂入字符数） =", distill.get("batchChars"))
    ins = distill.get("inputSources") or {}
    print("  inputSources =", json.dumps({k: v for k, v in ins.items() if k != "note"},
                                        ensure_ascii=False))
    print("  materialFiles（蒸馏真实来源，前 16 条）:")
    for m in distill.get("materialFiles", [])[:16]:
        print(f"    score={m['signalScore']:2d} [{m.get('kind', m['tool']):10s}] {m['relPath'][:100]}")
    conn = ck_store.ensure(settings)
    try:
        ops = ck_store.get_operators(conn)
        evs = ck_store.get_events(conn)
    finally:
        conn.close()
    print(f"  真实落库：events={len(evs)} operators={len(ops)}")
    for op in ops[:8]:
        print(f"    [{op['status']:11s}] anchors={len(op['event_anchor_ids'])} "
              f"type={op['type']:24s} rule={op['rule'][:70]}")
    for ev in evs[:5]:
        print(f"    event: {ev['description'][:90]}")

    # 3) 编译（真实 LLM；established 不足时如实记录 CKD002）
    precip = phase("precipitate", lambda: svc.precipitate())
    if is_error(precip):
        print("\n>>> 结论：真实模型在本次材料规模下未能产出 >=3 条事件锚定的算子，"
              "事件锚定铁律按设计拒绝编译。这是真实负结果，不伪造内核。")
        _dump_artifacts(settings)
        return 2
    print("  version =", precip["version"], "| operatorCount =", precip["operatorCount"])
    print("  voiceBaselineMeasured =", precip["voiceBaselineMeasured"])
    print("  measured(真实 token 计量) =", precip["measured"])
    print("  constraintsFolded =", precip["constraintsFolded"],
          "| voiceModelFolded =", precip["voiceModelFolded"])
    print("  samples =", json.dumps(precip["payload"].get("samples", [])[:2],
                                   ensure_ascii=False)[:400])
    print("  system_instruction =", str(precip["payload"].get("system_instruction", ""))[:220])
    print("  written =", precip["written"])

    # 4) context_block 导出（真实内核）
    block = context_block(precip["payload"])
    print("\n[context_block] 长度 =", len(block))
    print(block[:700])

    # 5) 零检索生成（真实 LLM）
    gen = phase("generate", lambda: svc.generate("怎么判断一个技术方案是真提效还是套壳", fmt="短帖"))
    if is_error(gen):
        _dump_artifacts(settings)
        return 2
    print("  model =", gen["model"], "| measured =", gen["measured"],
          "| tokens =", gen["promptTokens"], gen["completionTokens"])
    print("  zeroRetrieval =", gen["zeroRetrieval"], "| kernelVersion =", gen["kernelVersion"])
    print("  voiceGate =", json.dumps(gen.get("voiceGate"), ensure_ascii=False))
    print("  产出文本：\n", gen["text"][:700])

    # 6) 四项客观校验（真实 LLM 判语义两项，机械判另两项）
    verify = phase("verify", lambda: svc.verify(gen["text"]))
    if is_error(verify):
        _dump_artifacts(settings)
        return 2
    print(json.dumps({
        "stanceConsistencyRate": verify["stanceConsistencyRate"],
        "tensionRetentionRate": verify["tensionRetentionRate"],
        "voiceDistance": verify["voiceDistance"]["distance"],
        "voiceSimilarity": verify["voiceDistance"]["similarity"],
        "eventMappabilityRate": verify["eventMappability"]["rate"],
        "factualSentenceCount": verify["eventMappability"]["factualSentenceCount"],
        "unmappedFacts": verify["eventMappability"]["unmappedFacts"][:3],
        "componentAvailability": verify["componentAvailability"],
        "overallMeNess": verify["overallMeNess"],
        "partialMeNess": verify["partialMeNess"],
        "meNessVerdict": verify["meNessVerdict"],
        "aiFlavor": verify["aiFlavor"],
        "llmMeasured": verify["llmMeasured"],
    }, ensure_ascii=False, indent=2))

    # 7) 校准 + 二次编译（真实 LLM 提炼约束与声纹词条）
    calib = phase(
        "calibrate",
        lambda: svc.calibrate(gen["text"], like=False,
                              note="太像通用建议，没有从具体过程里长出来的判断，也缺可复验依据"),
    )
    if is_error(calib):
        _dump_artifacts(settings)
        return 2
    print("  constraintAdded =", calib["constraintAdded"])
    print("  voiceModelAdded =", calib["voiceModelAdded"])

    precip2 = phase("precipitate#2", lambda: svc.precipitate())
    if is_error(precip2):
        _dump_artifacts(settings)
        return 2
    print("  version =", precip2["version"],
          "| constraintsFolded =", precip2["constraintsFolded"],
          "| voiceModelFolded =", precip2["voiceModelFolded"])
    print("  constraints =", json.dumps(precip2["payload"]["constraints"],
                                        ensure_ascii=False)[:400])

    _dump_artifacts(settings)
    state = svc.get_state()
    print("\n[final state]", json.dumps({
        "kernel": state["kernel"], "readiness": state["readiness"],
        "operatorsByStatus": state["operatorsByStatus"], "eventTotal": state["eventTotal"],
    }, ensure_ascii=False))
    gate_ok = bool((gen.get("voiceGate") or {}).get("passed", True))
    verdict = verify.get("meNessVerdict")
    print("\n[真机判定] voiceGate.passed =", gate_ok, "| meNessVerdict =", verdict)
    if not gate_ok or verdict == "rejected":
        print(
            ">>> 链路工程闭环跑通，但真实模型产出被机械闸门判为通用 AI 八股："
            "评分作废（meNessVerdict=rejected）。这还不是「完全就是他写的」。\n"
            "    本次真实入口（个人知识库 + 蒸馏账本）已接入，声纹基线由真实语料机械实测；"
            "剩余瓶颈是本机 qwen2.5:7b 对语感禁令不买账，以及蒸馏材料受"
            " max_batches 成本闸门截断。换更强生成模型/放宽成本闸门再验，"
            "不得拿本次产出自称内核达标。"
        )
    else:
        print(">>> 真实 LLM 全链路跑通且机械闸门通过（产物均在隔离临时目录，真实 self-kb 未改动）")
    return 0


def _dump_artifacts(settings: Settings) -> None:
    root = Path(settings.self_kb_dir)
    print("\n[隔离产物清单]")
    for p in sorted(root.rglob("*")):
        if p.is_file():
            print(f"  {p.relative_to(root)}  ({p.stat().st_size} B)")
    md = root / "kernel" / "kernel.md"
    if md.exists():
        print("\n[kernel.md 前 600 字]")
        print(md.read_text(encoding="utf-8")[:600])


if __name__ == "__main__":
    code = 2
    try:
        code = main()
    finally:
        print("\n临时目录保留供核查（未自动删除）:", _TMP)
    sys.exit(code)
