"""认知内核（Cognitive Kernel）确定性端到端测试 —— 无需 Ollama。

⚠ 夹具声明（反编造纪律）：
本文件里所有「个人记录 / Agent 会话 / 认知算子 / 编译内核 / 生成文本」都是
**为验证代码路径而构造的夹具字符串**，不是用户真实材料，也不是真实认知内核产出。
所有数据写在 tempfile.TemporaryDirectory()，与真实
D:/projects/SystemSOP/Know/self-kb/ 物理隔离，测试结束即清理，绝不污染真实内核库。

测试策略：只替换 ChatEngine 的**网络生成**一层（FixtureEngine.complete），
保留 ChatEngine.complete_json 的真实 JSON 解析 / validator / 修复回路 / AIB005。
因此跑通的是真实业务代码路径，不是把 service 一起 mock 掉的空壳测试。

运行：
    .venv/Scripts/python.exe tests/test_cogkernel_e2e.py     # 退出码 0=全过 / 2=有失败
    .venv/Scripts/python.exe -m pytest tests/test_cogkernel_e2e.py -v
"""
from __future__ import annotations

import json
import sys
import tempfile
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from know_rag.chat.engine import ChatCompletion, ChatEngine, ChatEngineError, ChatTurn  # noqa: E402
from know_rag.config import Settings  # noqa: E402
from know_rag.self import prompts as P  # noqa: E402
from know_rag.self import store as ck_store  # noqa: E402
from know_rag.self.service import CognitiveKernelService, context_block  # noqa: E402

FIXTURE_TAG = "【测试夹具】"

# 三条真实事件描述（夹具）：供跨批次锚点累加 + 事件可映射率核验使用
EV1 = "在太原复核第一次蒸馏结果时，2026年11月13日发现跨批次锚点累加后状态没有重算。"
EV2 = "把两条算子规则合并后锚点累计到3条，2026年11月14日才转为 established。"
EV3 = "跑通零检索生成，2026年11月15日确认全程没有检索本人原话。"
EV4 = "复核扫描缓存改造后，2026年11月15日首屏状态查询从分钟级降到毫秒级。"
EV5 = "给校验补上事件可映射率，2026年11月15日逐条列出无依据的事实断言。"
EV6 = "把声纹基线改为机械实测，2026年11月15日禁止模型输出编造的量化值。"
RULE = "主张必须先摆可复验证据再下结论，证据不足时宁可不下结论（夹具算子规则）"


def _distill_payload(events):
    """构造合规的蒸馏响应：每条算子挂 3 个互不相同的真实事件 + 表面条目。"""
    refs = [e["ref"] for e in events]
    return {
        "events": events,
        "operators": [{
            "type": "value_axis", "rule": RULE, "eventRefs": refs,
            "source": "record", "confidence": 0.6,
        }],
        "entries": [{
            "category": "C", "title": "夹具认知：结论必须可复验",
            "content": "从复验蒸馏结果的过程里沉淀：任何结论先摆证据再下判断。",
            "quote": "", "date": "2026-11-15",
        }],
    }


def _ev(ref, description, date):
    return {"ref": ref, "description": description, "date": date, "domain": "tech"}

# 生成文本（夹具）：一句可映射事实 + 一句无事实观点 + 一句编造事实
GEN_TEXT = (
    "2026年11月13日在太原复核第一次蒸馏结果时，发现跨批次锚点累加后状态没有重算。"
    "结论得从过程里长出来，不能靠外部权威。"
    "2024年3月在北京完成37场线下分享，累计覆盖12000名观众，转化率达到18%。"
)

DISTILL_BATCH_1 = _distill_payload([
    _ev("e1", EV1, "2026-11-13"), _ev("e2", EV2, "2026-11-14"), _ev("e3", EV3, "2026-11-15"),
])
DISTILL_BATCH_2 = _distill_payload([
    _ev("e4", EV4, "2026-11-15"), _ev("e5", EV5, "2026-11-15"), _ev("e6", EV6, "2026-11-15"),
])
# 真机退化样本：第三人称行为总结 + 只挂 1 个事件，用于验证新 validator 会拦下并要求重出
DEGENERATE_BATCH = {
    "events": [_ev("e1", EV1, "2026-11-13")],
    "operators": [{
        "type": "value_axis", "rule": "用户倾向于避免使用AI工具，偏好手动完成。",
        "eventRefs": ["e1"], "source": "behavior", "confidence": 0.5,
    }],
    "entries": [],
}

KERNEL_PAYLOAD = {
    "system_instruction": FIXTURE_TAG + "以事件优先看问题，主张必带可复验证据，保留张力不拉平。",
    "constraints": [FIXTURE_TAG + "主张必须带可复验证据"],
    "samples": [{
        "operatorType": "value_axis",
        "ruleApplied": FIXTURE_TAG + "证据优先",
        "text": FIXTURE_TAG + "先把证据摆出来，再下结论。这是现造的演示句，不是原话。",
    }],
    "voice_model": {
        "statistical_fingerprint": FIXTURE_TAG + "句长方差大、逗号连珠、短句插入（不含编造量化值）",
        "signature_expressions": [FIXTURE_TAG + "先摆证据"],
        "forbidden_words": [FIXTURE_TAG + "禁用词A"],
    },
    "stance_index": [{"topic": FIXTURE_TAG + "套壳", "stance": FIXTURE_TAG + "拒绝套壳"}],
    "tension_set": [FIXTURE_TAG + "认命与不服气并存，不调和"],
}
VERIFY_PAYLOAD = {
    "stanceConsistencyRate": 0.8,
    "tensionRetentionRate": 0.7,
    "stanceNotes": FIXTURE_TAG + "立场说明",
    "tensionNotes": FIXTURE_TAG + "张力说明",
}
CALIB_PAYLOAD = {
    "constraint": FIXTURE_TAG + "不得空泛表态，必须给出可复验依据",
    "forbiddenWord": FIXTURE_TAG + "禁用词B",
    "signatureExpression": FIXTURE_TAG + "标志表达B",
}


class FixtureEngine(ChatEngine):
    """只替换 HTTP 生成；完整保留 complete_json 的解析/校验/修复回路。

    measured 恒为 False（prompt_tokens/completion_tokens 为 None），
    顺带验证「拿不到计量就如实标 false，不填估算值」这条纪律。
    """

    def __init__(self, settings: Settings, responder, distill_payloads=None,
                 forced_outputs=None):
        self.settings = settings
        self.provider = None
        self._responder = responder
        self._distill_queue = list(distill_payloads or [])
        self._forced = list(forced_outputs or [])
        self.calls: list[dict] = []
        self.bad_json_streak = 0
        self.fail_verify = False

    def describe(self) -> dict:
        return {"engine": "fixture-engine"}

    def complete(self, messages, *, json_mode=False, num_predict=None, temperature=0.0):
        turns = [ChatTurn.from_mapping(m) for m in messages]
        system = next((t.content for t in turns if t.role == "system"), "")
        user = next((t.content for t in turns if t.role == "user"), "")
        # user 保留全文：新增回归要核验蒸馏材料里确实带着真实入口的来源标签
        self.calls.append({"system": system[:100], "user": user, "jsonMode": json_mode})
        if self.fail_verify and "客观校验" in system:
            raise ChatEngineError("AIF002", FIXTURE_TAG + "模拟 LLM 离线")
        if self._forced:
            content = self._forced.pop(0)
        elif self.bad_json_streak > 0:
            self.bad_json_streak -= 1
            content = '{"bad": "缺字段的脏输出，用于触发修复回路"}'
        else:
            content = self._responder(system, user, self._distill_queue)
        return ChatCompletion(
            content=content, model="FIXTURE-ENGINE",
            prompt_tokens=None, completion_tokens=None, raw={},
        )


def _responder(system: str, user: str, distill_queue: list):
    if "蒸馏「认知算子」" in system:
        if not distill_queue:
            raise AssertionError(FIXTURE_TAG + "蒸馏响应队列已空：批次数超出夹具预期")
        return json.dumps(distill_queue.pop(0), ensure_ascii=False)
    if "编译成一个可装载" in system:
        return json.dumps(KERNEL_PAYLOAD, ensure_ascii=False)
    if "客观校验" in system:
        return json.dumps(VERIFY_PAYLOAD, ensure_ascii=False)
    if "不像他" in system:
        return json.dumps(CALIB_PAYLOAD, ensure_ascii=False)
    if "彻底改写" in system:
        return GEN_TEXT
    raise AssertionError(FIXTURE_TAG + "未预期的 prompt：" + system[:120])


def _settings(base: Path, *, with_records: bool = True, agent_root: Path | None = None,
              personal_roots: list[Path] | None = None) -> Settings:
    return Settings(
        self_kb_dir=base / "self-kb",
        # 确定性夹具必须与用户真实个人知识库（E:/Users/.../06-经验沉淀）物理隔离，
        # 否则测试会读到真实资料，recordCount/批次数断言全部失真。
        ck_personal_kb_roots=personal_roots if personal_roots is not None else [],
        agent_scan_roots={"workbuddy": [agent_root or (base / "no-such-agent-root")]},
        ck_distill_batch_chars=2000,
        ck_distill_max_batches=40,
        ck_event_anchor_min=3,
        ck_event_map_min_coverage=0.34,
        ck_voice_baseline_max_files=50,
        ck_factual_marker_min_len=2,
        ck_voice_var_cap=200.0,
        ck_voice_comma_density_cap=0.06,
        ck_voice_short_ratio_cap=0.2,
        ck_voice_forbidden_penalty=0.3,
        schema_max_repairs=1,
    )


def _write_records(base: Path, texts: list[str]) -> None:
    rec_dir = base / "self-kb" / "records"
    rec_dir.mkdir(parents=True, exist_ok=True)
    for i, text in enumerate(texts):
        (rec_dir / f"fixture_{i}.md").write_text(FIXTURE_TAG + text, encoding="utf-8")


def _service(settings: Settings, engine: FixtureEngine) -> CognitiveKernelService:
    return CognitiveKernelService(engine, lambda: ck_store.ensure(settings), settings=settings)


def _expect_error(fn, code: str) -> ChatEngineError:
    try:
        fn()
    except ChatEngineError as exc:
        assert exc.code == code, f"期望错误码 {code}，实际 {exc.code}: {exc.message}"
        return exc
    raise AssertionError(f"期望抛出 {code}，但调用正常返回了（闸门失效）")


# ───────────────────────── 用例 ─────────────────────────

def test_01_empty_material_is_rejected():
    """没有真实材料时蒸馏必须拒（CKD001），绝不编造命中或算子。"""
    with tempfile.TemporaryDirectory(prefix="ck-empty-") as td:
        s = _settings(Path(td), with_records=False)
        engine = FixtureEngine(s, _responder)
        svc = _service(s, engine)
        state = svc.get_state()
        assert state["recordCount"] == 0
        assert state["scanPending"] is True, "未执行扫描必须如实标记"
        assert state["tools"]["workbuddy"]["yieldTier"] == "unknown", "未扫描不得伪装成零命中"
        assert "未扫描" in state["note"]
        assert state["readiness"]["hasRecordsOrSessions"] is False
        _expect_error(lambda: svc.distill(), "CKD001")
        assert engine.calls == [], "无材料时不应调用 LLM"


def test_02_full_chain_cross_batch_anchor_and_calibration():
    """全链路 + 跨批次锚点累加修复 + samples/基线 + 反编造核验 + 校准折叠。"""
    with tempfile.TemporaryDirectory(prefix="ck-full-") as td:
        base = Path(td)
        # 三份各 ~1200 字符的夹具记录：按「实际喂入长度」截到每份 1000 字符，
        # 在 2000 字符预算下切成 2 批（回归：旧逻辑按全文长度装箱会让大文件独占一批）
        _write_records(base, ["复盘记录甲" * 200, "复盘记录乙" * 200, "复盘记录丙" * 200])
        s = _settings(base)
        engine = FixtureEngine(s, _responder, [DISTILL_BATCH_1, DISTILL_BATCH_2])
        svc = _service(s, engine)

        # 1) 扫描：如实报 records 数；不存在的工具根标 none；结果落缓存
        assert svc.get_state()["scanPending"] is True
        report = svc.scan()
        assert report["recordCount"] == 3
        assert report["tools"]["workbuddy"]["yieldTier"] == "none"
        assert (s.self_kb_dir / "scan_cache.json").exists()
        cached = svc.get_state()
        assert cached["scanPending"] is False
        assert cached["scannedAt"] is not None
        assert "读取扫描缓存" in cached["note"]

        # 2) 蒸馏：单批内各只有 1 / 2 个锚点，累加后 3 个 → 必须 established
        d = svc.distill()
        assert d["batches"] == 2, f"夹具应切 2 批，实际 {d['batches']}"
        assert d["eventsSeen"] == 6
        assert d["established"] == 1, "锚定达标后必须 established"
        assert sum(d["batchChars"]) > 0, "每批实际喂入字符数必须如实回报"
        assert d["materialFiles"], "蒸馏来源必须可溯源到真实文件"
        assert d["pending"] == 0
        assert d["statusRecomputed"] >= 0
        conn = ck_store.ensure(s)
        try:
            ops = ck_store.get_operators(conn)
            assert len(ops) == 1, "同一 (type, rule) 应合并为一条"
            assert len(ops[0]["event_anchor_ids"]) == 6, "两批各 3 个不同事件，累加并集应为 6"
            assert ops[0]["status"] == "established"
            assert abs(float(ops[0]["confidence"]) - 0.6) < 1e-9
            assert len(ck_store.get_events(conn)) == 6
        finally:
            conn.close()

        # 3) 编译：samples 校验通过 + 机械实测声纹基线（非模型编造）
        p = svc.precipitate()
        assert p["version"] == 1
        assert p["operatorCount"] == 1
        assert p["voiceBaselineMeasured"] is True
        assert p["measured"] is False, "夹具拿不到 usage，measured 必须如实为 false"
        assert p["payload"]["samples"][0]["operatorType"] == "value_axis"
        vm = p["payload"]["voice_model"]
        assert vm["measured_baseline"]["measuredBy"] == "mechanical"
        assert vm["measured_baseline"]["sourceFiles"] == 3
        kdir = s.self_kb_dir / "kernel"
        assert (kdir / "kernel.json").exists() and (kdir / "kernel.v1.json").exists()
        assert (kdir / "kernel.md").exists()
        assert "规则样例" in (kdir / "kernel.md").read_text(encoding="utf-8")
        assert "机械实测基线" in (kdir / "kernel.md").read_text(encoding="utf-8")

        # 4) context_block 导出：含 6 部分，且明确标注样例不可抄
        block = context_block(p["payload"])
        for section in ("系统指令", "硬约束", "声纹模型", "规则样例", "立场索引", "张力集"):
            assert f"## {section}" in block, f"context_block 缺 {section}"
        assert "非原话，不可抄" in block
        assert "机械实测基线" in block
        assert "已计入客观校验" in context_block(p["payload"], compact=True)

        # 5) 生成：零检索，装载内核
        g = svc.generate("夹具主题：怎么判断一个方案靠不靠谱", fmt="短帖")
        assert g["text"] == GEN_TEXT
        assert g["zeroRetrieval"] is True
        assert g["kernelVersion"] == 1
        assert g["voiceGate"]["passed"] is True, "夹具文本无八股痕迹，机械闸门应放行"
        gen_call = [c for c in engine.calls if c["jsonMode"] is False][0]
        assert "彻底改写" in gen_call["system"]

        # 6) 校验：四项客观闸门齐全 + 编造事实被拦下
        v = svc.verify(GEN_TEXT)
        assert abs(v["stanceConsistencyRate"] - 0.8) < 1e-9
        assert abs(v["tensionRetentionRate"] - 0.7) < 1e-9
        assert v["voiceDistance"]["similarity"] is not None
        em = v["eventMappability"]
        assert em["factualSentenceCount"] == 2, "只统计含事实标记的句子，观点句不算"
        assert em["mappedSentenceCount"] == 1
        assert len(em["unmappedFacts"]) == 1, "编造的事实句必须被逐条列出"
        assert "北京完成37场" in em["unmappedFacts"][0]["sentence"]
        assert abs(em["rate"] - 0.5) < 1e-9
        assert v["measuredComponentCount"] == 4
        assert v["overallMeNess"] is not None, "四项齐全应给出完整分"
        assert v["meNessVerdict"] == "measured"
        assert v["llmMeasured"] is False

        # 7) 校准：约束 + voice_model 词表都落盘
        c = svc.calibrate(GEN_TEXT, like=False, note=FIXTURE_TAG + "太像空泛表态，缺具体依据")
        assert c["constraintAdded"] is not None
        assert c["voiceModelAdded"] is not None
        assert (kdir / "constraints_extra.json").exists()
        assert (kdir / "voice_model_extra.json").exists()
        assert (kdir / "calibration_log.jsonl").exists()

        # 8) 二次编译：校准内容被折叠，版本递增
        p2 = svc.precipitate()
        assert p2["version"] == 2
        assert p2["constraintsFolded"] == 1
        assert p2["voiceModelFolded"] == 2, "1 条禁忌词 + 1 条标志表达"
        assert any("不得空泛表态" in x for x in p2["payload"]["constraints"])
        assert any("禁用词B" in x for x in p2["payload"]["voice_model"]["forbidden_words"])
        assert any("标志表达B" in x for x in p2["payload"]["voice_model"]["signature_expressions"])

        # 9) 状态聚合与 API 驼峰投影
        state = svc.get_state()
        assert state["kernel"]["version"] == 2
        assert state["readiness"]["hasKernel"] is True
        camel = ck_store.kernel_payload_camel(p2["payload"])
        assert camel["systemInstruction"].startswith(FIXTURE_TAG)
        assert camel["samples"][0]["operatorType"] == "value_axis"
        assert camel["voiceModel"]["measuredBaseline"]["sourceFiles"] == 3
        assert "system_instruction" not in camel, "API 边界不得漏出 snake_case"


def test_03_llm_unavailable_is_honest():
    """LLM 校验不可用时：语义两项 null、综合分 null，但机械项仍可测且 partial 分如实给。"""
    with tempfile.TemporaryDirectory(prefix="ck-offline-") as td:
        base = Path(td)
        _write_records(base, ["复盘记录甲" * 200, "复盘记录乙" * 200, "复盘记录丙" * 200])
        s = _settings(base)
        engine = FixtureEngine(s, _responder, [DISTILL_BATCH_1, DISTILL_BATCH_2])
        svc = _service(s, engine)
        svc.distill()
        svc.precipitate()
        engine.fail_verify = True
        v = svc.verify(GEN_TEXT)
        assert v["stanceConsistencyRate"] is None
        assert v["tensionRetentionRate"] is None
        assert v["llmMeasured"] is False
        assert v["overallMeNess"] is None, "缺分项不得掺假填充"
        assert v["measuredComponentCount"] == 2
        assert v["partialMeNess"] is not None, "可测的两项仍应给部分分"
        assert v["voiceDistance"]["similarity"] is not None
        assert v["eventMappability"]["rate"] is not None
        assert "未掺假填充" in v["honest"]


def test_04_no_records_baseline_unmeasurable():
    """无真实记录语料时：声纹基线不可测，如实 null，绝不填默认值。"""
    with tempfile.TemporaryDirectory(prefix="ck-norec-") as td:
        base = Path(td)
        agent_root = base / "agent"
        agent_root.mkdir(parents=True)
        (agent_root / "session.md").write_text(
            FIXTURE_TAG + "用户拒绝了空泛产出，要求给出可复验证据。", encoding="utf-8"
        )
        s = _settings(base, with_records=False, agent_root=agent_root)
        engine = FixtureEngine(s, _responder, [DISTILL_BATCH_1])
        svc = _service(s, engine)
        assert svc.scan()["recordCount"] == 0
        # 空库直接编译必须被闸门拒（不喂假算子凑数）
        _expect_error(lambda: svc.precipitate(), "CKD002")
        # 合规夹具蒸馏 → established，再验证「无 records 语料 → 声纹基线不可测」
        d = svc.distill()
        assert d["batches"] == 1
        assert d["established"] == 1
        p = svc.precipitate()
        assert p["voiceBaselineMeasured"] is False
        assert "measured_baseline" not in p["payload"]["voice_model"]
        v = svc.verify(GEN_TEXT)
        assert v["voiceDistance"]["distance"] is None
        assert v["voiceDistance"]["similarity"] is None
        assert "如实返回 null" in v["voiceDistance"]["note"]
        assert v["overallMeNess"] is None


def test_05_repair_loop_and_exhaustion():
    """真实 complete_json：脏输出触发一次修复可过；连续脏输出耗尽 → AIB005。"""
    with tempfile.TemporaryDirectory(prefix="ck-repair-") as td:
        s = _settings(Path(td))

        def validator(d):
            return None if isinstance(d, dict) and "samples" in d else "缺少字段：samples"

        engine = FixtureEngine(s, _responder, [])
        engine.bad_json_streak = 1
        data, comp = engine.complete_json(
            [ChatTurn("system", P.PRECIPITATE_SYSTEM), ChatTurn("user", "x")],
            validator=validator,
        )
        assert "samples" in data
        assert comp.repair_count == 1
        assert len(engine.calls) == 2, "一次脏输出 + 一次修复"

        engine2 = FixtureEngine(s, _responder, [])
        engine2.bad_json_streak = 9
        _expect_error(
            lambda: engine2.complete_json(
                [ChatTurn("system", P.PRECIPITATE_SYSTEM), ChatTurn("user", "x")],
                validator=validator,
            ),
            "AIB005",
        )


def test_07_state_never_triggers_full_agent_scan():
    """首屏 /state 绝不能跑全量扫描（实测曾达 135s，会把页面挂死）。"""
    from know_rag.self import scan as scan_mod

    with tempfile.TemporaryDirectory(prefix="ck-statefast-") as td:
        s = _settings(Path(td), with_records=False)
        svc = _service(s, FixtureEngine(s, _responder))
        original = scan_mod.scan_agent_roots

        def boom(*_args, **_kwargs):
            raise AssertionError(FIXTURE_TAG + "get_state 触发了全量扫描（首屏性能回归）")

        scan_mod.scan_agent_roots = boom
        try:
            state = svc.get_state()
            assert state["scanPending"] is True
            assert state["tools"]["workbuddy"]["yieldTier"] == "unknown"
        finally:
            scan_mod.scan_agent_roots = original


def test_06_operator_type_vocabulary_and_validation():
    """8 类算子受控词表；蒸馏 validator 必须拦住越界 type / 悬空 eventRefs / 越界 confidence。"""
    assert len(P.OPERATOR_TYPE_CODES) == 8
    assert "tension_structure" in P.OPERATOR_TYPE_CODES
    assert P.distill_material([], []) != ""
    assert "已验证材料" in P.distill_material([], [])
    assert P.generate_material({"system_instruction": "x"}, "t", "长文")[0].role == "system"
    # 空内核的 context_block 明确告知未编译，不假装成功
    assert "尚未编译" in context_block(None)


def test_08_distill_validator_rejects_degenerate_output():
    """真机退化回归：第三人称描述句 / 单事件锚点必须被 validator 拦下并要求重出。"""
    with tempfile.TemporaryDirectory(prefix="ck-validator-") as td:
        base = Path(td)
        _write_records(base, ["复盘记录甲" * 200, "复盘记录乙" * 200, "复盘记录丙" * 200])
        s = _settings(base)
        engine = FixtureEngine(
            s, _responder,
            distill_payloads=[DISTILL_BATCH_1, DISTILL_BATCH_2],
            forced_outputs=[json.dumps(DEGENERATE_BATCH, ensure_ascii=False)],
        )
        svc = _service(s, engine)
        d = svc.distill()
        assert d["batches"] == 2
        assert d["established"] == 1
        json_calls = [c for c in engine.calls if c["jsonMode"] is True]
        assert len(json_calls) == 3, (
            "2 批各 1 次 + 退化输出重出 1 次 = 3 次 JSON 调用；"
            f"实际 {len(json_calls)} 次说明 validator 没拦住退化输出"
        )


def test_09_cross_batch_status_recompute_regression():
    """store 层回归：跨批累加到阈值后，status 必须按真实锚点数重算为 established。"""
    with tempfile.TemporaryDirectory(prefix="ck-anchor-") as td:
        s = _settings(Path(td), with_records=False)
        threshold = int(s.ck_event_anchor_min)
        conn = ck_store.ensure(s)
        try:
            eids = [ck_store.upsert_event(conn, description=x) for x in (EV1, EV2, EV3)]
            ck_store.upsert_operators(conn, [{
                "type": "value_axis", "rule": RULE,
                "event_anchor_ids": eids[:1], "source_ref": "fixture", "confidence": 0.5,
            }], event_anchor_min=threshold)
            assert ck_store.get_operators(conn)[0]["status"] == "pending"
            ck_store.upsert_operators(conn, [{
                "type": "value_axis", "rule": RULE,
                "event_anchor_ids": eids[1:], "source_ref": "fixture", "confidence": 0.7,
            }], event_anchor_min=threshold)
            row = ck_store.get_operators(conn)[0]
            assert len(row["event_anchor_ids"]) == threshold
            assert row["status"] == "established", "累加到阈值仍未转 established（漏判回归）"
            assert ck_store.recompute_statuses(conn, threshold) == 0
        finally:
            conn.close()


def test_10_session_material_rejects_config_and_binary():
    """真机诊断回归：蒸馏语料只能是真实会话，配置元数据 / 二进制乱码不得混入。

    真实负结果：旧采样按 os.walk 顺序取每工具前 N 个文件，命中的全是
    installed-plugins.json 之类应用配置，深层 session_memory 一个都没取到；
    GB18030 兜底解码还把 Chrome LevelDB 二进制伪装成中文混进语料。
    """
    from know_rag.self import scan as scan_mod

    with tempfile.TemporaryDirectory(prefix="ck-material-") as td:
        base = Path(td)
        agent_root = base / "agent"
        (agent_root / "memory" / "projects" / "x").mkdir(parents=True)
        (agent_root / "app").mkdir(parents=True)
        # 应用配置 / 元数据：不是认知事件
        (agent_root / "app" / "installed-plugins.json").write_text(
            '{"plugins": []}', encoding="utf-8")
        (agent_root / "app" / "notification-preferences.v1.json").write_text(
            '{"turnMode": "unfocused"}', encoding="utf-8")
        # 真实会话记录：天然带 intent/actions/outcome/learned
        (agent_root / "memory" / "projects" / "x" / "session_memory_abc.jsonl").write_text(
            json.dumps({
                "intent": "用户拒绝了空泛产出，要求逐条给出可复验证据",
                "actions": ["复核真实字节", "列出未映射事实"],
                "outcome": "闸门拦下编造的事实句", "learned": ["缺依据就返回 null"],
            }, ensure_ascii=False), encoding="utf-8")
        # 二进制乱码：utf-16/gb18030 兜底会伪装成中文，必须被自然语言门禁拦住
        (agent_root / "memory" / "projects" / "x" / "trajectory_corrupt.jsonl").write_bytes(
            bytes([0xFF, 0xFE, 0x00, 0x41]) * 60 + "䰉十彔阱횔䎤ँ".encode("utf-8") * 40)

        s = _settings(base, with_records=False, agent_root=agent_root)
        texts = scan_mod.collect_session_texts(s, max_files_per_tool=10)
        paths = [t["relPath"] for t in texts]
        assert any("session_memory" in p for p in paths), "真实会话文件必须被选中"
        assert not any("installed-plugins" in p or "notification-preferences" in p for p in paths), \
            "应用配置不得冒充会话语料"
        assert not any("corrupt" in p for p in paths), "二进制乱码不得进入蒸馏语料"
        assert all(t["signalScore"] > 0 for t in texts)

        assert scan_mod._session_signal_score("app/installed-plugins.json", 100) == 0
        assert scan_mod._session_signal_score("app/notification-preferences.v1.json", 100) == 0
        assert scan_mod._session_signal_score(
            "memory/projects/x/session_memory_a.jsonl", 1171) > 0
        assert scan_mod._looks_like_natural_text(
            "我亲自核了你目录的真实字节，别拿占位数据糊弄我。") is True
        assert scan_mod._looks_like_natural_text("偭ྍ\x00Ā䰉十彔阱횔䎤ँ") is False


def test_11_zero_factual_and_ai_flavor_gate_are_honest():
    """真机回归：零事实句不得按满分计；八股套话必须被机械闸门否决，不许靠 LLM 自评抬分。"""
    from know_rag.self.service import _ai_flavor_hits

    with tempfile.TemporaryDirectory(prefix="ck-honest-") as td:
        base = Path(td)
        _write_records(base, ["复盘记录甲" * 200, "复盘记录乙" * 200, "复盘记录丙" * 200])
        s = _settings(base)
        engine = FixtureEngine(s, _responder, [DISTILL_BATCH_1, DISTILL_BATCH_2])
        svc = _service(s, engine)
        svc.distill()
        svc.precipitate()

        # 真机曾产出零事实句的八股文，旧逻辑给 rate=1.0 让 partialMeNess 虚高到 0.933
        plain = "结论得从过程里长出来，不能靠外部权威。"
        em = svc._event_mappability(plain, [])
        assert em["factualSentenceCount"] == 0
        assert em["rate"] is None, "零事实句没有可核验对象，绝不能按满分计"
        assert "不按满分计" in em["note"]

        eight = ("首先，**实际效果验证** 是关键。其次，用户反馈也是重要参考。"
                 "再者，可持续性至关重要。最后，总而言之要从多个维度进行综合评估。")
        hits = _ai_flavor_hits(eight)
        assert len(hits) >= int(s.ck_ai_flavor_min_hits)
        assert "Markdown 加粗小标题/分点列表" in hits

        v = svc.verify(eight)
        assert v["eventMappability"]["rate"] is None
        assert v["aiFlavor"]["passed"] is False
        assert v["overallMeNess"] is None, "八股痕迹过多时不得报 me-ness 达标"
        assert v["meNessVerdict"] == "rejected"
        assert v["partialMeNess"] is None, "rejected 时不许保留虚高的部分分"
        assert "别拿部分分当通过" in v["honest"]


def test_12_samples_fabrication_is_mechanically_removed():
    """真机回归：第一人称虚构经历 / 八股连接词的规则样例必须被机械剔除，且不补造替代。"""
    from know_rag.self.service import _filter_samples

    samples = [
        {"operatorType": "decision_algorithm", "ruleApplied": "r1",
         "text": "在设计一个网站界面之前，我首先确定了目标是提升用户体验。"},
        {"operatorType": "meaning_engine", "ruleApplied": "r2",
         "text": "通过观察真实使用反馈来改进功能，而不是依赖调研报告。"},
        {"operatorType": "perception_filter", "ruleApplied": "r3",
         "text": "总之先明确目标类别，再具体化方向。"},
    ]
    kept, rejected = _filter_samples(samples)
    assert len(kept) == 1, "只保留合规样例，绝不改写或补造"
    assert kept[0]["operatorType"] == "meaning_engine"
    assert len(rejected) == 2
    assert any("第一人称" in r for r in rejected)
    assert any("八股" in r for r in rejected)


def test_13_personal_kb_and_ledger_are_the_real_inputs():
    """方向纠正回归：认知体系最初入口 = 个人知识库 + AI 工具会话记忆/记录蒸馏账本。

    不再要求把资料手工搬进空的 self-kb/records/；蒸馏材料必须带两类来源标签，
    状态页必须如实报出两类文件数。
    """
    with tempfile.TemporaryDirectory(prefix="ck-real-input-") as td:
        base = Path(td)
        root = base / "06-经验沉淀"
        (root / "Know画像导出").mkdir(parents=True)
        (root / "蒸馏账本" / "trae-all-ledger").mkdir(parents=True)
        kb_text = FIXTURE_TAG + "主张：任何结论都要能被复验。理由：经历过营销口径数字翻车。适用：技术方案。强度：强。" * 12
        ledger_text = FIXTURE_TAG + "类别 C 认知（夹具）：用户纠正 AI 不要给默认值，要求先检索真实证据再下笔。" * 12
        (root / "Know画像导出" / "30-认知-通用.txt").write_text(kb_text, encoding="utf-8")
        (root / "蒸馏账本" / "trae-all-ledger" / "05-cognition.md").write_text(ledger_text, encoding="utf-8")

        s = _settings(base, personal_roots=[root])
        engine = FixtureEngine(s, _responder, [DISTILL_BATCH_1])
        svc = _service(s, engine)

        state = svc.get_state()
        assert state["inputSources"]["personalFileCount"] == 2
        assert state["inputSources"]["byKind"] == {"record": 1, "ledger": 1}, \
            "必须区分个人知识库与蒸馏账本，不能混成一个 record 数"
        assert state["inputSources"]["dropboxFileCount"] == 0, \
            "真实入口不依赖 self-kb/records 手工投放"
        assert state["recordCount"] == 2
        assert state["readiness"]["hasRecordsOrSessions"] is True

        d = svc.distill(max_record_files=20, max_session_files=0)
        assert d["batches"] == 1
        assert d["inputSources"]["chunksByKind"] == {"record": 1, "ledger": 1}
        assert any(Path(p) == root for p in d["inputSources"]["personalKbRoots"])
        kinds = {m["kind"] for m in d["materialFiles"]}
        assert {"record", "ledger"} <= kinds, "蒸馏来源必须可溯源到两类真实入口"
        material = engine.calls[0]["user"]
        assert "个人知识库" in material and "AI工具会话蒸馏账本" in material, \
            "提示词必须让模型看见材料来自哪个入口"
        assert "06-经验沉淀/Know画像导出" in material
        assert "06-经验沉淀/蒸馏账本" in material


def test_14_personal_kb_chunks_are_round_robin():
    """大账本不得独占字符预算：第 1 轮必须先覆盖每一个真实文件。"""
    from know_rag.self import scan as SCAN
    with tempfile.TemporaryDirectory(prefix="ck-roundrobin-") as td:
        base = Path(td)
        root = base / "06-经验沉淀"
        (root / "蒸馏账本" / "trae-all-ledger").mkdir(parents=True)
        (root / "Know画像导出").mkdir(parents=True)
        big = FIXTURE_TAG + "真实复盘记录：先摆证据再下结论，反复核对才敢写。" * 500
        (root / "蒸馏账本" / "trae-all-ledger" / "01-deeds.md").write_text(big, encoding="utf-8")
        (root / "Know画像导出" / "00-个人档案.txt").write_text(FIXTURE_TAG + "档案夹具" * 500, encoding="utf-8")
        (root / "Know画像导出" / "40-思路-通用.txt").write_text(FIXTURE_TAG + "思路夹具" * 500, encoding="utf-8")
        s = _settings(base, personal_roots=[root])
        s.ck_record_chunk_chars = 1000
        s.ck_record_max_chunks_per_file = 4
        chunks = SCAN.collect_personal_records(s)
        first_round = [c["relPath"].split("#")[0] for c in chunks[:3]]
        assert len(set(first_round)) == 3, \
            f"前 3 片必须分别来自 3 个不同文件，实际 {first_round}"
        assert sum(1 for c in chunks if "01-deeds.md" in c["relPath"]) == 4
        summary = SCAN.personal_kb_summary(s)
        assert summary["personalFileCount"] == 3
        assert summary["byKind"] == {"record": 2, "ledger": 1}


def test_15_insufficient_anchors_land_pending_not_rejected():
    """锚点数 < 阈值的算子按设计落 pending，不再整批一票否决。

    真机证据（agnes-2.5-flash）：一批抽出 6 个真实事件、10 条高质量运行规则，
    但多数只挂 1~2 个锚；整批否决把好算子陪葬、修复回路耗尽 AIB005。
    铁律约束的是 established 门槛，不是算子的存在权。
    """
    with tempfile.TemporaryDirectory(prefix="ck-pending-") as td:
        base = Path(td)
        _write_records(base, ["复盘记录甲" * 200])
        s = _settings(base)
        payload = {
            "events": [
                _ev("e1", EV1, "2026-11-13"),
                _ev("e2", EV2, "2026-11-14"),
                _ev("e3", EV3, "2026-11-15"),
            ],
            "operators": [
                {"type": "value_axis", "rule": RULE, "eventRefs": ["e1"],
                 "source": "record", "confidence": 0.6},
                {"type": "meaning_engine", "rule": "结论必须从真实过程长出来（夹具）。",
                 "eventRefs": ["e1", "e2"], "source": "record", "confidence": 0.5},
            ],
            "entries": [],
        }
        engine = FixtureEngine(s, _responder, distill_payloads=[payload])
        svc = _service(s, engine)
        d = svc.distill(max_record_files=1, max_session_files=0)
        json_calls = [c for c in engine.calls if c["jsonMode"] is True]
        assert len(json_calls) == 1, "锚点不足不得触发修复回路（整批否决已废除）"
        assert d["eventsSeen"] == 3
        assert d["established"] == 0
        assert d["pending"] == 2, "锚点 <3 的算子必须落 pending，等待跨批累加"
        conn = ck_store.ensure(s)
        try:
            ops = ck_store.get_operators(conn)
            assert len(ops) == 2
            assert all(op["status"] == "pending" for op in ops)
            assert sorted(len(op["event_anchor_ids"]) for op in ops) == [1, 2], \
                "锚点数必须如实落库（1 与 2），不得补锚或丢锚"
        finally:
            conn.close()


def test_16_profile_surface_and_kernel_are_written_back():
    """蒸馏沉淀写回个人画像：表面分册（八类）+ 认知内核，手动输入也可落库。"""
    with tempfile.TemporaryDirectory(prefix="ck-profile-") as td:
        base = Path(td)
        _write_records(base, ["复盘记录甲" * 200])
        s = _settings(base)
        s.profile_kb_dir = base / "06-经验沉淀" / "个人画像"
        quote = "先把证据摆出来，再下结论。这是原话夹具，一字不改。"
        payload = {
            "events": [
                _ev("e1", EV1, "2026-11-13"),
                _ev("e2", EV2, "2026-11-14"),
                _ev("e3", EV3, "2026-11-15"),
            ],
            "operators": [{
                "type": "value_axis", "rule": RULE, "eventRefs": ["e1", "e2", "e3"],
                "source": "record", "confidence": 0.6,
            }],
            "entries": [
                {"category": "C", "title": "夹具认知：证据优先",
                 "content": "从复盘里沉淀的具体认知，带背景与结果细节。",
                 "quote": "", "date": "2026-11-15"},
                {"category": "Q", "title": "关于证据的原话",
                 "content": "他说：先把证据摆出来，再下结论。",
                 "quote": quote, "date": "2026-11-15"},
            ],
        }
        engine = FixtureEngine(s, _responder, distill_payloads=[payload])
        svc = _service(s, engine)
        d = svc.distill(max_record_files=1, max_session_files=0)
        assert d["entriesStored"] == 2
        assert d["entriesByCategory"] == {"C": 1, "Q": 1}

        sync = svc.sync_profile()
        root = Path(sync["profileDir"])
        assert len(sync["written"]) == 10, "总览 + 八类分册 + 认知内核 = 10 个投影文件"
        for f in sync["written"]:
            assert Path(f).exists()
        deeds = (root / "80-原话.md").read_text(encoding="utf-8")
        assert quote in deeds, "Q 类必须逐字保留原话，不许改写"
        kernel_md = (root / "90-认知内核.md").read_text(encoding="utf-8")
        assert RULE in kernel_md, "内核分册必须包含算子规则（AI 学得像他的关键）"
        assert "## 装载指令（context_block）" not in kernel_md, "未编译内核时不得假装有装载指令"

        # 手动输入：写库 + 自动重投影
        added = svc.add_entry("E", "手工经验条目", "自己写进去的经验内容。", date="2026-11-16")
        assert added["entryId"]
        exp = (root / "60-经验.md").read_text(encoding="utf-8")
        assert "手工经验条目" in exp and "手动输入" in exp
        prof = svc.profile()
        counts = {c["code"]: c["count"] for c in prof["categories"]}
        assert counts["E"] == 1 and counts["C"] == 1 and counts["Q"] == 1


def test_17_write_brief_outputs_kernel_package_not_llm_text():
    """self write 语义（2026-11-16 纠正）：CLI 只输出内核装载包，不调 LLM 产创作文本。

    创作发生在 AI 会话侧：外部 AI 装载 context_block 后自行创作，
    需要真实事/信息时按需读取个人画像八类分册。
    """
    with tempfile.TemporaryDirectory(prefix="ck-brief-") as td:
        base = Path(td)
        _write_records(base, ["复盘记录甲" * 200])
        s = _settings(base)
        payload = {
            "events": [
                _ev("e1", EV1, "2026-11-13"),
                _ev("e2", EV2, "2026-11-14"),
                _ev("e3", EV3, "2026-11-15"),
            ],
            "operators": [{
                "type": "value_axis", "rule": RULE, "eventRefs": ["e1", "e2", "e3"],
                "source": "record", "confidence": 0.6,
            }],
            "entries": [],
        }
        engine = FixtureEngine(s, _responder, distill_payloads=[payload])
        svc = _service(s, engine)
        svc.distill(max_record_files=1, max_session_files=0)
        p = svc.precipitate()
        assert p["operatorCount"] >= 1, "内核编译后才有装载包可出"

        calls_before = len(engine.calls)
        brief = svc.write_brief("怎么判断真提效还是套壳", fmt="短帖")
        assert len(engine.calls) == calls_before, "装载包输出不得调用 LLM——创作在 AI 会话侧"
        assert brief["zeroRetrieval"] is True
        assert brief["kernelVersion"] >= 1
        assert brief["topic"] == "怎么判断真提效还是套壳" and brief["fmt"] == "短帖"
        cb = brief["contextBlock"]
        assert "## 系统指令" in cb and "## 硬约束" in cb, "context_block 必须全量可装载"
        assert "（认知内核尚未编译" not in cb, "已编译内核的装载包不得输出未编译占位"
        assert brief["profileFiles"]["Q"] == "80-原话.md"
        assert brief["kernelFile"] == "90-认知内核.md"
        assert "个人画像" in brief["profileDir"], "画像路径指引必须指向八类分册所在目录"

        # 无内核场景：诚实报错，不产空包
        with tempfile.TemporaryDirectory(prefix="ck-brief-empty-") as td2:
            s2 = _settings(Path(td2))
            svc2 = _service(s2, FixtureEngine(s2, _responder, distill_payloads=[]))
            try:
                svc2.write_brief("任意题目")
                raise AssertionError("未编译内核时 write_brief 必须报错（CKD003）")
            except ChatEngineError as exc:
                assert "CKD003" in str(getattr(exc, "code", "")) or "尚未编译内核" in str(exc)


if __name__ == "__main__":
    tests = [(n, f) for n, f in sorted(globals().items()) if n.startswith("test_") and callable(f)]
    failed = 0
    for name, func in tests:
        try:
            func()
            print(f"PASS  {name}")
        except Exception as exc:  # noqa: BLE001
            failed += 1
            print(f"FAIL  {name}: {type(exc).__name__}: {exc}")
            traceback.print_exc()
    print(f"\n{len(tests) - failed}/{len(tests)} passed")
    sys.exit(2 if failed else 0)
