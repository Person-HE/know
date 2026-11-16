"""认知内核服务（编排扫描 / 蒸馏 / 编译 / 生成 / 校验 / 校准）。

设计纪律（见 docs/cogkernel-design.md）：
- 复用 ChatEngine（本地 Ollama）+ complete_json 严格校验 + 修复回路；复用 prompts.ANTI_FABRICATION。
- 所有阈值从 config 取（ck_event_anchor_min / ck_distill_batch_chars / ck_distill_max_batches）。
- 全部走「零检索生成」：生成时装载内核跑他的逻辑，不检索他的原话内容。
- 诚实边界：没有真实记录/会话就如实报错，绝不编造命中或算子；算子未锚够事件就 pending。
- db_factory 返回 self-kb 的独立连接（与通用 KB 物理隔离），沿用 chat/cognition.py 的注入范式。
"""
from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from typing import Any, Callable

from know_rag.chat.engine import ChatEngine, ChatEngineError, ChatTurn
from know_rag.chat.prompts import ANTI_FABRICATION
from know_rag.config import Settings, get_settings
from know_rag.self import prompts as P
from know_rag.self import scan as SCAN
from know_rag.self import store as STORE

_log = logging.getLogger("know_rag.self.service")

_KERNEL_DIRNAME = "kernel"
_CALIB_LOG = "calibration_log.jsonl"
_CALIB_EXTRA = "constraints_extra.json"
_CALIB_VOICE = "voice_model_extra.json"
# 扫描结果缓存：state 是前端首屏高频查询，绝不重复全量扫描 6 个巨型目录。
# 只有显式 self scan 才更新；未扫描时如实标 scanPending=true，不把「未扫描」写成零命中。
_SCAN_CACHE = "scan_cache.json"

# 事实性断言标记：多位数字 / 百分比 / 引号专名 / 书名号篇名。
# 只有带这些标记的句子才进入「事件可映射率」统计——零检索产出本来就不该复述
# 他的真实经历，要求每句都映射事件会与零检索自相矛盾；核验的是**具体事实有没有依据**。
_FACTUAL_RE = re.compile(r"\d{2,}|\d+(?:\.\d+)?%|[「『\"“][^」』\"”]{2,}[」』\"”]|《[^》]{2,}》")
# 真机 qwen2.5:7b 实测：模型会把算子写成第三人称行为总结（「用户倾向于…」），
# 那是「描述他」不是「运行他」。机械拦下，交给修复回路重出，不放进算子库。
_DESCRIPTIVE_RE = re.compile(
    r"(用户|他|她)(倾向于|偏好|认为|喜欢|会|通常|往往|习惯|拒绝|使用了|配置了|选择了)"
    r"|^(用户|他|她|该用户)"
)
_PUNCT_RE = re.compile(r"[\s，。！？!?、；：;,.()（）\[\]【】\"“”「」『』《》…—\-]")

# 通用 AI 八股痕迹（机械检测，不交给模型自评）：与「判断从具体过程长出来」直接冲突。
# 真机 qwen2.5:7b 曾产出「首先/其次/再者/最后/总而言之」+ 加粗小标题 + 分点罗列，
# 却被 LLM 自评的两项语义比率抬到高分；这里给出客观反证，不参与四项求分。
_AI_FLAVOR_PHRASES = (
    "首先", "其次", "再者", "总而言之", "综上所述", "值得注意的是",
    "需要注意的是", "至关重要", "必不可少", "从多个维度", "多维度",
    "进行综合评估", "综合考量", "在当今", "多个方面",
)
_AI_FLAVOR_STRUCT_RE = re.compile(r"\*\*[^*\n]{1,30}\*\*|^\s*(?:[-*]|\d+[.、])\s", re.M)


# 规则样例反编造：样例只演示「规则怎么作用于一个新句子」，不许用第一人称
# 叙述一段没发生过的经历，也不许带八股连接词。真机 7b 无视提示词禁令，机械兜底。
_SAMPLE_FIRST_PERSON_RE = re.compile(r"(^|[^你他她它])我(们)?|咱(们)?")
_SAMPLE_BOILERPLATE_RE = re.compile(r"首先|其次|再者|总之|最后|综上所述")


def _filter_samples(samples: list) -> tuple[list, list[str]]:
    """剔除违反反编造纪律的规则样例；只剔除，不改写、不补造（宁缺勿滥）。"""
    kept: list = []
    rejected: list[str] = []
    for s in samples:
        if not isinstance(s, dict):
            rejected.append("非对象样例")
            continue
        text = str(s.get("text") or "")
        problems: list[str] = []
        if _SAMPLE_FIRST_PERSON_RE.search(text):
            problems.append("第一人称叙述经历")
        if _SAMPLE_BOILERPLATE_RE.search(text):
            problems.append("八股连接词")
        if problems:
            rejected.append(f"{s.get('operatorType', '?')}: {'/'.join(problems)}")
        else:
            kept.append(s)
    return kept, rejected


def _ai_flavor_hits(text: str) -> list[str]:
    """机械列出生成文本里的通用 AI 八股痕迹；命中过多说明内核没装载到生成层。

    真机教训：只判「是否出现过结构标记」会把 6 条编号小标题算成 1 次，
    于是 hitCount=2 < 3 误判通过。按**实际出现次数**计入（最多 6 个，防长文无限放大）。
    """
    src = str(text or "")
    hits = [p for p in _AI_FLAVOR_PHRASES if p in src]
    structural = _AI_FLAVOR_STRUCT_RE.findall(src)[:6]
    hits.extend("Markdown 加粗小标题/分点列表" for _ in structural)
    return hits


def _char_trigrams(text: str) -> set[str]:
    """中文字符 3-gram 集合（去空白与标点），用于客观覆盖率比对；不引入分词依赖。"""
    clean = _PUNCT_RE.sub("", str(text or ""))
    if len(clean) < 3:
        return {clean} if clean else set()
    return {clean[i : i + 3] for i in range(len(clean) - 2)}


def _is_factual_sentence(sentence: str) -> bool:
    return bool(_FACTUAL_RE.search(str(sentence or "")))


def _raw_voice_stats(text: str) -> dict:
    """纯机械的原始声纹统计（句长方差 / 逗号密度 / 短句占比），不调用 LLM。

    同一函数既用于从真实记录语料测基线，也用于测生成文本，保证两者口径完全一致。
    """
    sentences = [s for s in re.split(r"[。！？!?\n]", str(text or "")) if s.strip()]
    n = len(sentences)
    if n == 0:
        return {"lenVar": 0.0, "commaDensity": 0.0, "shortRatio": 0.0, "sentenceCount": 0}
    lens = [len(s) for s in sentences]
    avg = sum(lens) / n
    var = sum((x - avg) ** 2 for x in lens) / n
    commas = str(text).count("，") + str(text).count(",")
    return {
        "lenVar": float(var),
        "commaDensity": float(commas / max(1, len(str(text)))),
        "shortRatio": float(sum(1 for s in sentences if len(s) <= 6) / n),
        "sentenceCount": n,
    }


def _rel_diff(a: float, b: float) -> float:
    """对称相对差异，值域 0~1；分子分母同量纲，无需引入业务阈值（1e-9 仅防除零）。"""
    return abs(float(a) - float(b)) / (abs(float(a)) + abs(float(b)) + 1e-9)


# ── 模块级工具：内核 → 文本块（供生成注入 + 外部 AI 粘贴）──────────────────
def context_block(payload: dict | None, compact: bool = False) -> str:
    """把编译内核渲染成文本块；compact=True 时省略立场/张力/样例明细（校验用，省 token）。

    samples 是「算子在行动中」的现造演示，不是用户原话——导出时明确标注，
    避免外部 AI 把它当素材抄回去（这正是旧三块失败的根因）。
    """
    if not payload:
        return "（认知内核尚未编译：请先 self distill 再 self precipitate）"
    lines: list[str] = []
    lines.append("## 系统指令")
    lines.append(str(payload.get("system_instruction", "") or "（无）"))
    cons = payload.get("constraints") or []
    lines.append("\n## 硬约束")
    lines += [f"- {c}" for c in cons] or ["- （无）"]
    vm = payload.get("voice_model") or {}
    lines.append("\n## 声纹模型")
    lines.append("指纹：" + str(vm.get("statistical_fingerprint") or "（无）"))
    baseline = vm.get("measured_baseline")
    if isinstance(baseline, dict) and baseline.get("measuredBy") == "mechanical":
        lines.append(
            "机械实测基线：" + str(baseline.get("note") or "来自真实记录语料，非模型生成")
        )
    sig = vm.get("signature_expressions") or []
    if sig:
        lines.append("标志表达：" + "；".join(str(x) for x in sig))
    fb = vm.get("forbidden_words") or []
    if fb:
        lines.append("禁忌词：" + "、".join(str(x) for x in fb))
    si = payload.get("stance_index") or []
    ten = payload.get("tension_set") or []
    smp = payload.get("samples") or []
    if compact:
        lines.append(
            f"\n（立场 {len(si)} 条 / 张力 {len(ten)} 条 / 规则样例 {len(smp)} 条，已计入客观校验）"
        )
    else:
        lines.append("\n## 规则样例（算子在行动中 · 现造演示，非原话，不可抄）")
        lines += [
            f"- [{s.get('operatorType', '')}] 规则：{s.get('ruleApplied', '')} → {s.get('text', '')}"
            for s in smp
        ] or ["- （本次无合规规则样例：模型产出的样例含第一人称虚构经历或八股连接词，已机械剔除，未补造替代）"]
        lines.append("\n## 立场索引")
        lines += [f"- {s.get('topic', '')}：{s.get('stance', '')}" for s in si] or ["- （无）"]
        lines.append("\n## 张力集")
        lines += [f"- {t}" for t in ten] or ["- （无）"]
    return "\n".join(lines)


def _truncate(text: str, n: int) -> str:
    return text if len(text) <= n else text[:n] + " …（截断）"


def _now() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _camel(s: str) -> str:
    parts = s.split("_")
    return parts[0] + "".join(p[:1].upper() + p[1:] for p in parts[1:])


# ── 服务 ──────────────────────────────────────────────────────────────────
class CognitiveKernelService:
    def __init__(self, engine: ChatEngine, db_factory: Callable[[], Any], settings: Settings | None = None):
        self.engine = engine
        self._db = db_factory
        self.settings = settings or get_settings()

    # ── 输入源：扫描（诚实报命中，不编造）──────────────────────────────
    def _read_scan_cache(self) -> dict | None:
        path = Path(self.settings.self_kb_dir) / _SCAN_CACHE
        if not path.exists():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8") or "{}")
        except Exception:
            return None
        if not isinstance(data, dict) or not isinstance(data.get("tools"), dict):
            return None
        return data

    def _write_scan_cache(self, report: dict, record_count: int, scanned_at: str) -> None:
        slim = {
            tool: {
                "hits": int(r.get("hits", 0)),
                "parseErrors": int(r.get("parseErrors", 0)),
                "yieldTier": r.get("yieldTier", "none"),
                "expectedTier": r.get("expectedTier", "low"),
                "signalFileCount": int(r.get("signalFileCount", 0)),
                "roots": list(r.get("roots") or []),
            }
            for tool, r in report.items()
        }
        path = Path(self.settings.self_kb_dir) / _SCAN_CACHE
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(
                json.dumps({"scannedAt": scanned_at, "recordCount": record_count,
                            "tools": slim}, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        except OSError as exc:
            _log.warning("scan cache write failed: %s", exc)

    def scan(self) -> dict:
        report = SCAN.scan_agent_roots(self.settings)
        record_count = SCAN.count_records(self.settings)
        sources = SCAN.personal_kb_summary(self.settings)
        scanned_at = _now()
        result = {
            "tools": report,
            "recordCount": record_count,
            "recordDir": str(Path(self.settings.self_kb_dir) / "records"),
            "inputSources": sources,
            "scannedAt": scanned_at,
            "note": (
                "真实入口是「个人知识库 + AI 智能体工具会话记忆/记录蒸馏账本」（只读自动消费），"
                "6 工具原始目录只是辅助行为信号，self-kb/records 只是可选补充投放口。"
                "hits 是文本候选数，不等于可用会话数；signalFileCount 才是高信号会话数。"
                "配置/元数据/缓存不进语料，稀疏源如实标 yieldTier='none'。"
            ),
        }
        self._write_scan_cache(report, record_count, scanned_at)
        return result

    def _collect_source_records(self, max_files: int = 400) -> list[dict]:
        """认知体系最初的两个入口（方向纠正后的唯一正解）。

        输入 A 个人知识库 + 输入 B AI 工具会话记忆/记录蒸馏账本：只读自动消费
        `ck_personal_kb_roots` 下用户早已存在的真实资料，绝不要求手工搬进
        self-kb/records/；后者仅作为可选补充投放口，且明确标 kind='dropbox'。
        """
        out: list[dict] = [
            {"relPath": r["relPath"], "text": r["text"],
             "kind": r.get("kind", "record"), "root": r.get("root", "")}
            for r in SCAN.collect_personal_records(self.settings)
        ]
        drop_root = str(Path(self.settings.self_kb_dir) / "records")
        out += [
            {"relPath": "self-kb/records/" + str(r.get("relPath", "")),
             "text": r.get("text", ""), "kind": "dropbox", "root": drop_root}
            for r in SCAN.collect_record_texts(self.settings)
        ]
        return out[:max_files]

    # ── 蒸馏：抽 8 类算子 + 事件锚 ─────────────────────────────────────
    def _build_batches(self, records: list[dict], sessions: list[dict]) -> list[tuple[list[dict], list[dict]]]:
        budget = int(self.settings.ck_distill_batch_chars)
        max_batches = int(self.settings.ck_distill_max_batches)
        # 交错打平（每 2 份知识库/账本材料插 1 份行为信号），避免真实入口把
        # 字符预算吃光、辅助行为信号永远进不了蒸馏。单侧为空时退化为原顺序。
        items: list[tuple[str, dict]] = []
        ri = si = 0
        while ri < len(records) or si < len(sessions):
            for _ in range(2):
                if ri < len(records):
                    items.append(("r", records[ri]))
                    ri += 1
            if si < len(sessions):
                items.append(("s", sessions[si]))
                si += 1
        batches: list[tuple[list[dict], list[dict]]] = []
        cur_r: list[dict] = []
        cur_s: list[dict] = []
        cur_len = 0

        def flush() -> None:
            nonlocal cur_r, cur_s, cur_len
            if cur_r or cur_s:
                batches.append((cur_r, cur_s))
            cur_r, cur_s, cur_len = [], [], 0

        for tag, item in items:
            item_len = len(item.get("text", "") or "")
            if cur_len + item_len > budget and (cur_r or cur_s):
                flush()
                if len(batches) >= max_batches:
                    break
            if tag == "r":
                cur_r.append(item)
            else:
                cur_s.append(item)
            cur_len += item_len
        flush()
        return batches[:max_batches]

    def distill(self, max_record_files: int = 400, max_session_files: int = 200) -> dict:
        # 入口 A/B：个人知识库 + AI 工具会话蒸馏账本（真实落点，只读自动消费）
        records = self._collect_source_records(max_record_files)
        # 辅助：6 工具原始会话的行为信号
        sessions = SCAN.collect_session_texts(
            self.settings, max_files_per_tool=max(1, max_session_files // 6 + 1)
        )[:max_session_files]
        if not records and not sessions:
            raise ChatEngineError(
                "CKD001",
                "没有可蒸馏的真实材料：个人知识库根（ck_personal_kb_roots）不存在或全被"
                "门禁过滤，self-kb/records 也未投放，且未扫描到任何智能体会话文本。"
                "请确认 E:/Users/LENOVO/Documents/06-经验沉淀 与 agent_scan_roots 真实存在。",
            )

        # 先截断到「真正喂给模型的长度」再切批。旧逻辑按原始全文长度（最多 60k）
        # 贪婪装箱，却只喂截断后的 2k~3k 字符，结果是每个大文件独占一批、
        # 4 批只覆盖 4 个片段，模型物理上找不到 ≥3 个互不相同的真实事件。
        budget = int(self.settings.ck_distill_batch_chars)
        rec_cap = max(500, budget // 2)
        ses_cap = max(400, budget // 3)
        # 这里必须精确切片，不能用 _truncate（它会追加「…（截断）」后缀，
        # 使截后长度大于 cap，装箱时每个文件又独占一批，重现上面的缺陷）。
        feed_records = [
            {"relPath": r["relPath"], "text": str(r["text"] or "")[:rec_cap],
             "kind": r.get("kind", "record")}
            for r in records
        ]
        feed_sessions = [
            {"relPath": s["relPath"], "tool": s["tool"], "text": str(s["text"] or "")[:ses_cap]}
            for s in sessions
        ]

        batches = self._build_batches(feed_records, feed_sessions)
        if not batches:
            raise ChatEngineError("CKD001", "材料存在但被字符预算切分为 0 批，请检查 ck_distill_batch_chars。")

        event_anchor_min = int(self.settings.ck_event_anchor_min)
        merged_ops: list[dict] = []
        merged_entries: list[dict] = []
        total_events = 0

        for bi, (batch_r, batch_s) in enumerate(batches):
            material = P.distill_material(batch_r, batch_s)

            def validate(d: Any) -> str | None:
                if not isinstance(d, dict):
                    return "输出必须是 JSON 对象"
                evs = d.get("events")
                ops = d.get("operators")
                if not isinstance(evs, list) or not isinstance(ops, list):
                    return "events 与 operators 都必须是数组"
                refs = {str(e.get("ref", "")) for e in evs if isinstance(e, dict) and e.get("ref")}
                if len(refs) < event_anchor_min:
                    return (f"本批至少要抽出 {event_anchor_min} 条互不相同的真实事件"
                            f"（当前 {len(refs)} 条）；请从材料里再找出真实发生过的"
                            "经历/决策/纠正/拒斥，不要编造。")
                for op in ops:
                    if not isinstance(op, dict):
                        return "operators 元素必须是对象"
                    if str(op.get("type")) not in P.OPERATOR_TYPE_CODES:
                        return f"type 必须在 {list(P.OPERATOR_TYPE_CODES)} 之内"
                    rule = str(op.get("rule") or "").strip()
                    if not rule:
                        return "operator 缺少非空 rule"
                    if _DESCRIPTIVE_RE.search(rule):
                        return ("rule 写成了第三人称行为总结（如『用户倾向于…』『他偏好…』）；"
                                "必须改成可复用的运行规则句式，例如『遇到 X 时，先 A 再 B』。")
                    if str(op.get("source")) not in ("record", "behavior"):
                        return "source 必须是 record 或 behavior"
                    op_refs = [str(r) for r in (op.get("eventRefs") or [])]
                    if not op_refs:
                        return ("每条算子至少要挂 1 个真实事件；"
                                f"本批 events 数组里的 ref 是 {sorted(refs)}，"
                                "请把 rule 能被这些事件支撑的算子挂上去，不要凭空写规则。")
                    # 锚点数 < 阈值不再整批否决：按设计落 pending，等跨批累加补锚
                    # （upsert_operators 做锚点并集 + recompute_statuses 按累加数重算）。
                    # 整批一票否决会把 10 条好算子陪葬 1 条锚点不足的算子，逼出 AIB005。
                    for ref in op_refs:
                        if ref not in refs:
                            return (f"eventRefs 引用了未定义的事件 ref：{ref}；"
                                    f"本批可用的 ref 是 {sorted(refs)}，不得编造。")
                    conf = op.get("confidence")
                    if not isinstance(conf, (int, float)) or not (0 <= float(conf) <= 1):
                        return "confidence 必须是 0~1 的数字"
                entries = d.get("entries")
                if not isinstance(entries, list):
                    return "entries 必须是数组（没有就给空数组）"
                max_entries = int(self.settings.ck_profile_max_entries_per_batch)
                if len(entries) > max_entries:
                    return (f"entries 最多 {max_entries} 条；材料里没有就别凑数刷量，"
                            "宁可少给，每条都要具体、带细节。")
                for en in entries:
                    if not isinstance(en, dict):
                        return "entries 元素必须是对象"
                    cat = str(en.get("category") or "").strip().upper()
                    if cat not in STORE.PROFILE_CATEGORIES:
                        return f"entry.category 必须在 {list(STORE.PROFILE_CATEGORIES)} 之内"
                    if not str(en.get("title") or "").strip() or not str(en.get("content") or "").strip():
                        return "entry 缺少非空 title / content"
                    if cat == "Q" and not str(en.get("quote") or "").strip():
                        return "Q 类（原话）必须带逐字 quote；改写、概括都不算原话。"
                return None

            data, comp = self.engine.complete_json(
                P.sys(P.distill_system(event_anchor_min), material),
                validator=validate,
                num_predict=int(self.settings.ck_distill_num_predict),
            )

            # 落事件（按 description 去重），建立 ref → 真实 id 映射
            conn = self._db()
            try:
                ref_map: dict[str, str] = {}
                for e in data.get("events", []):
                    if not isinstance(e, dict):
                        continue
                    desc = str(e.get("description") or "").strip()
                    if not desc:
                        continue
                    eid = STORE.event_id_by_description(conn, desc)
                    if not eid:
                        eid = STORE.upsert_event(
                            conn,
                            description=desc,
                            date=str(e.get("date") or ""),
                            domain=str(e.get("domain") or "self"),
                            source_ref=f"batch{bi}",
                        )
                    ref_map[str(e.get("ref"))] = eid
                total_events += len(ref_map)

                for op in data.get("operators", []):
                    anchors = [ref_map[r] for r in (op.get("eventRefs") or []) if r in ref_map]
                    merged_ops.append({
                        "type": str(op.get("type")),
                        "rule": str(op.get("rule")).strip(),
                        "event_anchor_ids": anchors,
                        "source_ref": "distill",
                        "confidence": float(op.get("confidence", 0.5)),
                        "status": "established" if len(anchors) >= event_anchor_min else "pending",
                    })

                # 表面条目（认知体系八类）：与算子同批抽出，落 ck_entries，供个人画像投影
                batch_tools = sorted({str(s.get("tool") or "") for s in batch_s if s.get("tool")})
                for en in data.get("entries", []):
                    if not isinstance(en, dict):
                        continue
                    merged_entries.append({
                        "category": str(en.get("category") or "").strip().upper(),
                        "title": str(en.get("title") or "").strip(),
                        "content": str(en.get("content") or "").strip(),
                        "quote": str(en.get("quote") or "").strip(),
                        "date": str(en.get("date") or "").strip(),
                        "tool": "、".join(batch_tools),
                        "source_ref": f"batch{bi}",
                        "origin": "distill",
                    })
            finally:
                conn.close()

        # 统一落库（按 type+rule 去重，跨批累加锚点）；status 以累加后的真实锚点数为准
        conn = self._db()
        try:
            STORE.upsert_operators(conn, merged_ops, event_anchor_min=event_anchor_min)
            STORE.upsert_entries(conn, merged_entries)
            # 全表重算：修复历史脏数据，保证铁律对整张表一致成立
            status_recomputed = STORE.recompute_statuses(conn, event_anchor_min)
            by_status = STORE.operator_counts(conn)
            by_type = STORE.count_by_type(conn)
            entries_by_category = STORE.entry_counts(conn)
        finally:
            conn.close()

        # 可溯源：内核究竟从哪些真实文件蒸馏出来（不把配置/缓存冒充会话）
        material = [
            {"tool": str(s.get("tool", "")), "relPath": str(s.get("relPath", "")),
             "signalScore": int(s.get("signalScore", 0)), "kind": "session"}
            for s in sessions[:16]
        ] + [
            {"tool": "record", "relPath": str(r.get("relPath", "")),
             "signalScore": 0, "kind": str(r.get("kind", "record"))}
            for r in records[:24]
        ]
        source_chars = sum(len(str(r.get("text") or "")) for r in records)
        fed_chars = sum(sum(len(x["text"]) for x in br + bs) for br, bs in batches)
        by_kind: dict[str, int] = {}
        for r in records:
            k = str(r.get("kind", "record"))
            by_kind[k] = by_kind.get(k, 0) + 1
        return {
            "batches": len(batches),
            "eventsSeen": total_events,
            "operatorsMerged": len(merged_ops),
            "entriesStored": len(merged_entries),
            "entriesByCategory": entries_by_category,
            "byStatus": by_status,
            "byType": by_type,
            "eventAnchorMin": event_anchor_min,
            "established": int(by_status.get("established", 0)),
            "pending": int(by_status.get("pending", 0)),
            "statusRecomputed": int(status_recomputed),
            "generatedBy": str(self.engine.describe().get("engine", "unknown")),
            "materialFiles": material,
            "batchChars": [sum(len(x["text"]) for x in br + bs) for br, bs in batches],
            # 真实入口 + 覆盖度，如实回报「没全量蒸馏」而不是假装全读过了
            "inputSources": {
                "personalKbRoots": [str(r) for r in self.settings.ck_personal_kb_roots],
                "chunksByKind": by_kind,
                "recordChunks": len(records),
                "sessionChunks": len(sessions),
                "sourceChars": source_chars,
                "fedChars": fed_chars,
                "coverageLimited": fed_chars < source_chars,
                "note": (
                    "输入 A = 个人知识库；输入 B = AI 工具会话记忆/记录蒸馏账本；"
                    "session = 6 工具原始行为信号（辅助）；dropbox = self-kb/records 补充投放。"
                    "fedChars < sourceChars 即受字符/批次成本闸门截断，未覆盖部分如实标注。"
                ),
            },
        }

    # ── 编译：established 算子 → 可装载内核 ────────────────────────────
    def _load_calibration_extra(self, filename: str, default: Any) -> Any:
        """读校准回写文件；缺失/损坏如实返回默认值，不猜内容。"""
        path = Path(self.settings.self_kb_dir) / _KERNEL_DIRNAME / filename
        if not path.exists():
            return default
        try:
            return json.loads(path.read_text(encoding="utf-8") or "")
        except Exception:
            return default

    def _voice_baseline(self) -> dict | None:
        """从真实入口（个人知识库 + 蒸馏账本 + 补充投放）机械实测声纹统计基线。

        严守反编造：数值全部由 `_raw_voice_stats` 实测得到，绝不让 LLM 生成，
        也绝不在没有真实记录时填默认值——无语料就返回 None，声纹距离随之不可测。
        """
        max_files = int(self.settings.ck_voice_baseline_max_files)
        records = self._collect_source_records(max_files)
        if not records:
            return None
        joined = "\n".join(str(r.get("text") or "") for r in records)
        stats = _raw_voice_stats(joined)
        by_kind: dict[str, int] = {}
        for r in records:
            k = str(r.get("kind", "record"))
            by_kind[k] = by_kind.get(k, 0) + 1
        return {
            "measuredBy": "mechanical",
            "sourceFiles": len(records),
            "sourceChunksByKind": by_kind,
            "lenVar": round(stats["lenVar"], 3),
            "commaDensity": round(stats["commaDensity"], 5),
            "shortRatio": round(stats["shortRatio"], 4),
            "note": f"由真实入口的 {len(records)} 份切片机械实测（{by_kind}），非模型生成、非估计值",
        }

    def precipitate(self, fmt: str = "json") -> dict:
        conn = self._db()
        try:
            established = STORE.get_operators(conn, status="established")
            if not established:
                raise ChatEngineError(
                    "CKD002",
                    "没有 established 算子，无法编译内核。请先 distill 并让算子锚定够 "
                    f"≥{int(self.settings.ck_event_anchor_min)} 条真实事件（否则停留在 pending）。",
                )
            # 折叠校准回写：硬约束 + 声纹词表（均来自用户真实「不像」反馈）
            extra_constraints = self._load_calibration_extra(_CALIB_EXTRA, [])
            if not isinstance(extra_constraints, list):
                extra_constraints = []
            voice_extra = self._load_calibration_extra(_CALIB_VOICE, {})
            if not isinstance(voice_extra, dict):
                voice_extra = {}

            def validate(d: Any) -> str | None:
                if not isinstance(d, dict):
                    return "输出必须是 JSON 对象"
                for key in ("system_instruction", "constraints", "samples",
                            "voice_model", "stance_index", "tension_set"):
                    if key not in d:
                        return f"缺少字段：{key}"
                if not isinstance(d["constraints"], list):
                    return "constraints 必须是数组"
                smp = d["samples"]
                if not isinstance(smp, list):
                    return "samples 必须是数组"
                for s in smp:
                    if not isinstance(s, dict):
                        return "samples 元素必须是对象"
                    if str(s.get("operatorType")) not in P.OPERATOR_TYPE_CODES:
                        return f"samples.operatorType 必须是 {list(P.OPERATOR_TYPE_CODES)} 之一"
                    if not str(s.get("text") or "").strip():
                        return "samples.text 不能为空（样例用来演示规则，不是空占位）"
                vm = d["voice_model"]
                if not isinstance(vm, dict) or not all(k in vm for k in ("statistical_fingerprint", "signature_expressions", "forbidden_words")):
                    return "voice_model 必须含 statistical_fingerprint / signature_expressions / forbidden_words"
                if not isinstance(d["stance_index"], list) or not isinstance(d["tension_set"], list):
                    return "stance_index 与 tension_set 必须是数组"
                return None

            material = P.precipitate_material(established)
            data, comp = self.engine.complete_json(
                P.sys(P.PRECIPITATE_SYSTEM, material),
                validator=validate,
                num_predict=3000,
            )
            # 真机 7b 会把「我首先确定了…」这类第一人称虚构经历写进样例；
            # 提示词禁令拦不住，机械剔除并且不补造，避免虚构经历混进可导出内核。
            data["samples"], samples_rejected = _filter_samples(list(data.get("samples") or []))
            if extra_constraints:
                data["constraints"] = list(data.get("constraints", [])) + [
                    str(c) for c in extra_constraints if str(c).strip()
                ]

            # 声纹词表折叠（去重保序）
            voice_folded = 0
            vm = dict(data.get("voice_model") or {})
            for key in ("forbidden_words", "signature_expressions"):
                merged = list(vm.get(key) or []) + list(voice_extra.get(key) or [])
                deduped = list(dict.fromkeys(str(x) for x in merged if str(x).strip()))
                voice_folded += max(0, len(deduped) - len(list(vm.get(key) or [])))
                vm[key] = deduped

            # 机械实测基线（无真实记录语料则如实不写，声纹距离返回 None）
            baseline = self._voice_baseline()
            if baseline is not None:
                vm["measured_baseline"] = baseline
            data["voice_model"] = vm

            last = STORE.get_kernel(conn)
            version = (int(last["version"]) if last else 0) + 1
            STORE.set_kernel(conn, version, data)
            kernel_id = version
        finally:
            conn.close()

        # 回写 self-kb/kernel/ 供人读 + 外部 AI 直接取
        written = self._write_kernel_files(version, data, established, fmt)
        return {
            "version": version,
            "kernelId": kernel_id,
            "payload": data,
            "operatorCount": len(established),
            "constraintsFolded": len(extra_constraints),
            "voiceModelFolded": voice_folded,
            "voiceBaselineMeasured": baseline is not None,
            "samplesKept": len(data.get("samples") or []),
            "samplesRejected": samples_rejected,
            "written": written,
            "generatedBy": str(self.engine.describe().get("engine", "unknown")),
            "measured": comp.measured,
        }

    def _write_kernel_files(self, version: int, payload: dict, established: list[dict], fmt: str) -> list[str]:
        kdir = Path(self.settings.self_kb_dir) / _KERNEL_DIRNAME
        kdir.mkdir(parents=True, exist_ok=True)
        written: list[str] = []
        # 1) 最新内核 JSON（外部 AI 取这个）
        jpath = kdir / "kernel.json"
        jpath.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        written.append(str(jpath))
        # 2) 版本化快照
        vpath = kdir / f"kernel.v{version}.json"
        vpath.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        written.append(str(vpath))
        # 3) 人类可读 MD
        md = self._kernel_markdown(version, payload, established)
        mpath = kdir / "kernel.md"
        mpath.write_text(md, encoding="utf-8")
        written.append(str(mpath))
        return written

    @staticmethod
    def _kernel_markdown(version: int, payload: dict, established: list[dict]) -> str:
        vm = payload.get("voice_model") or {}
        lines = [
            f"# 认知内核 v{version}",
            f"> 编译于 {_now()}，来源算子 {len(established)} 条（established）。",
            "",
            "## 系统指令",
            str(payload.get("system_instruction", "")),
            "",
            "## 硬约束",
        ]
        lines += [f"- {c}" for c in (payload.get("constraints") or [])] or ["- （无）"]
        lines += ["", "## 声纹模型", f"指纹：{vm.get('statistical_fingerprint','')}"]
        baseline = vm.get("measured_baseline")
        if isinstance(baseline, dict) and baseline.get("measuredBy") == "mechanical":
            lines.append(
                f"机械实测基线：句长方差 {baseline.get('lenVar')} / 逗号密度 "
                f"{baseline.get('commaDensity')} / 短句占比 {baseline.get('shortRatio')}"
                f"（{baseline.get('note')}）"
            )
        else:
            lines.append("机械实测基线：未测（self-kb/records 无真实记录，未填默认值）")
        sig = vm.get("signature_expressions") or []
        if sig:
            lines.append("标志表达：" + "；".join(str(x) for x in sig))
        fb = vm.get("forbidden_words") or []
        if fb:
            lines.append("禁忌词：" + "、".join(str(x) for x in fb))
        lines += ["", "## 规则样例（算子在行动中 · 现造演示，非原话）"]
        samples = payload.get("samples") or []
        lines += [
            f"- [{s.get('operatorType','')}] {s.get('ruleApplied','')} → {s.get('text','')}"
            for s in samples
        ] or ["- （本次无合规规则样例：含第一人称虚构经历或八股连接词的样例已机械剔除，未补造替代）"]
        lines += ["", "## 立场索引"]
        lines += [f"- {s.get('topic','')}：{s.get('stance','')}" for s in (payload.get("stance_index") or [])] or ["- （无）"]
        lines += ["", "## 张力集"]
        lines += [f"- {t}" for t in (payload.get("tension_set") or [])] or ["- （无）"]
        return "\n".join(lines)

    # ── 生成：装载内核，零检索产出 ─────────────────────────────────────
    def generate(self, topic: str, fmt: str = "长文") -> dict:
        topic = str(topic or "").strip()
        if not topic:
            raise ChatEngineError("CKP001", "topic 不能为空")
        conn = self._db()
        try:
            krow = STORE.get_kernel(conn)
        finally:
            conn.close()
        if not krow:
            raise ChatEngineError("CKD003", "尚未编译内核（precipitate），无法以他的逻辑生成。请先蒸馏并编译。")
        payload = krow["payload"]

        msgs = P.generate_material(payload, topic, fmt)
        comp = self.engine.complete(msgs, json_mode=False, num_predict=2000, temperature=0.4)
        # 真机 qwen2.5:7b 对提示词里的语感禁令不买账，仍会吐编号八股。
        # 不阻断交付（那是偷偷降级），但必须自带机械标注，不许把八股文当成「他写的」。
        hits = _ai_flavor_hits(comp.content)
        gate_min = int(self.settings.ck_ai_flavor_min_hits)
        return {
            "topic": topic,
            "fmt": fmt,
            "text": comp.content,
            "model": comp.model,
            "measured": comp.measured,
            "promptTokens": comp.prompt_tokens,
            "completionTokens": comp.completion_tokens,
            "generatedBy": str(self.engine.describe().get("engine", "unknown")),
            "kernelVersion": int(krow["version"]),
            "zeroRetrieval": True,
            "voiceGate": {
                "passed": len(hits) < gate_min,
                "hitCount": len(hits),
                "hits": list(dict.fromkeys(hits))[:10],
                "threshold": gate_min,
                "note": "机械套话检测（非模型自评）；不通过时这段文本不应被视为「他写的」，仅供核查。",
            },
        }

    # ── 装载包：CLI 只交内核，创作发生在 AI 会话侧 ─────────────────────
    def write_brief(self, topic: str, fmt: str = "") -> dict:
        """输出内核装载包（context_block + 创作纪律 + 画像文件指引），**不调用 LLM**。

        职责边界（2026-11-16 用户纠正）：CLI 的职责是把内核交给外部 AI——
        AI 装载 context_block 后自己按题目创作；需要真实事/信息时 AI 自行
        读取个人画像八类分册按需取用。CLI 直接产创作文本不是本命令的职责
        （那是 generate demo 链路的职责）。
        """
        topic = str(topic or "").strip()
        if not topic:
            raise ChatEngineError("CKP001", "topic 不能为空")
        conn = self._db()
        try:
            krow = STORE.get_kernel(conn)
        finally:
            conn.close()
        if not krow:
            raise ChatEngineError(
                "CKD003", "尚未编译内核（precipitate），无法输出装载包。请先蒸馏并编译。"
            )
        return {
            "topic": topic,
            "fmt": str(fmt or "").strip(),
            "kernelVersion": int(krow["version"]),
            "zeroRetrieval": True,
            "contextBlock": context_block(krow["payload"]),
            "profileDir": str(self.settings.profile_kb_dir),
            "profileFiles": dict(self._PROFILE_FILES),
            "kernelFile": self._KERNEL_FILE,
            "generatedAt": _now(),
        }

    # ── 校验：me-ness 机械拆解 ────────────────────────────────────────
    def verify(self, text: str) -> dict:
        """me-ness 四项客观拆解（设计稿 §2.4）：立场 / 张力 / 声纹统计距离 / 事件可映射率。

        纪律：声纹距离与事件可映射率**纯机械**，不交给模型自评；
        LLM 只判立场与张力两项语义比率。任一分项不可测即如实 null，不填默认值。
        """
        text = str(text or "").strip()
        if not text:
            raise ChatEngineError("CKV001", "校验文本不能为空")
        conn = self._db()
        try:
            krow = STORE.get_kernel(conn)
            events = STORE.get_events(conn) if krow else []
        finally:
            conn.close()
        if not krow:
            raise ChatEngineError("CKD003", "尚未编译内核，无法校验。请先 precipitate。")
        payload = krow["payload"]

        voice = self._voice_metrics(text, payload)
        event_map = self._event_mappability(text, events)
        voice_distance = self._voice_distance(text, payload)
        # 机械反证：LLM 自评的两项语义比率容易给八股文抬分，这里不听模型自评
        ai_hits = _ai_flavor_hits(text)
        ai_min = int(self.settings.ck_ai_flavor_min_hits)
        ai_passed = len(ai_hits) < ai_min

        # 语义两项用 LLM 判，但标注 measured；失败如实降级
        msgs = [ChatTurn("system", P.VERIFY_SYSTEM),
                ChatTurn("user", P.verify_material(payload, text))]
        try:
            data, comp = self.engine.complete_json(msgs, num_predict=800)
            stance_rate = self._clamp01(data.get("stanceConsistencyRate"))
            tension_rate = self._clamp01(data.get("tensionRetentionRate"))
            stance_notes = str(data.get("stanceNotes") or "")
            tension_notes = str(data.get("tensionNotes") or "")
            llm_measured = comp.measured
        except ChatEngineError as exc:
            stance_rate = tension_rate = None
            stance_notes = tension_notes = f"LLM 校验不可用：{exc.message}"
            llm_measured = False

        components = {
            "stanceConsistencyRate": stance_rate,
            "tensionRetentionRate": tension_rate,
            "voiceSimilarity": voice_distance["similarity"],
            "eventMappabilityRate": event_map["rate"],
        }
        measured_values = [v for v in components.values() if v is not None]
        # 严格口径：四项齐全才给完整分；缺一项即为 None（不掺假）
        overall = round(sum(measured_values) / 4, 3) if len(measured_values) == 4 else None
        # 辅助口径：只按可测项求均值，并明示「仅 N/4 项」，方便缺项时仍有可观测信息
        partial = round(sum(measured_values) / len(measured_values), 3) if measured_values else None
        # 机械套话闸门是硬否决：真机上 LLM 自评给了 0.8 / 1.0，而文本满是编号八股，
        # 部分分因此虚高到 0.9。这种情况下总分与部分分都作废，如实标 rejected。
        if not ai_passed:
            overall = None
            partial = None
            verdict = "rejected"
        elif overall is not None:
            verdict = "measured"
        else:
            verdict = "incomplete"
        return {
            "voiceMetrics": voice,
            "voiceDistance": voice_distance,
            "eventMappability": event_map,
            "stanceConsistencyRate": stance_rate,
            "tensionRetentionRate": tension_rate,
            "stanceNotes": stance_notes,
            "tensionNotes": tension_notes,
            "llmMeasured": llm_measured,
            "componentAvailability": {k: v is not None for k, v in components.items()},
            "overallMeNess": overall,
            "partialMeNess": partial,
            "meNessVerdict": verdict,
            "measuredComponentCount": len(measured_values),
            "aiFlavor": {
                "hits": ai_hits,
                "hitCount": len(ai_hits),
                "threshold": ai_min,
                "passed": ai_passed,
                "note": "机械检测通用 AI 八股（套话词 + 加粗小标题/分点），不是模型自评；"
                        "命中过多时否决 overallMeNess。",
            },
            "honest": (
                "overallMeNess 为 None 表示四项未全部测得或机械套话闸门否决，未掺假填充；"
                "partialMeNess 仅按已测得分项求均值，不是完整评分。"
                + ("" if ai_passed else
                   f" 机械检测到 {len(ai_hits)} 处通用 AI 套话（{'、'.join(ai_hits[:5])}），"
                   "meNessVerdict=rejected，总分与部分分均作废，别拿部分分当通过。")
                + ("" if event_map["rate"] is not None else
                   " 事件可映射率无事实句或无依据时返回 null，不按满分计。")
            ),
        }

    @staticmethod
    def _clamp01(x: Any) -> float | None:
        try:
            v = float(x)
        except (TypeError, ValueError):
            return None
        return max(0.0, min(1.0, v))

    def _event_mappability(self, text: str, events: list[dict]) -> dict:
        """事件可映射率（设计稿 §2.4）：含事实性断言的句子能否追溯到真实事件/事实 id。

        机械核验，非 LLM 自评。只查**带事实标记**的句子——零检索产出本就不该复述
        他的真实经历，要求每句都映射事件会与零检索自相矛盾。核验的是编造没编造。
        """
        sentences = [s.strip() for s in re.split(r"[。！？!?\n]", text) if s.strip()]
        factual = [s for s in sentences if _is_factual_sentence(s)]
        if not factual:
            # 真机教训：qwen2.5:7b 生成过一篇零事实句的八股文，旧逻辑给 rate=1.0，
            # 让 partialMeNess 虚高到 0.933，看起来「反编造闸门通过」。
            # 没有可核验对象 ≠ 通过；如实返回 null，绝不把闸门空转伪装成分数。
            return {
                "rate": None,
                "factualSentenceCount": 0,
                "mappedSentenceCount": 0,
                "unmappedFacts": [],
                "mappedEventIds": [],
                "coverageThreshold": float(self.settings.ck_event_map_min_coverage),
                "note": "文本无事实性断言（数字/年份/专名），本项没有可核验对象，"
                        "如实返回 null；不按满分计，避免把闸门空转伪装成通过。",
            }

        refs: list[dict] = []
        for e in events:
            desc = str(e.get("description") or "").strip()
            if desc:
                grams = _char_trigrams(desc)
                if grams:
                    refs.append({"id": str(e.get("id") or ""), "grams": grams})
        if not refs:
            # 事件表为空时退回真实入口语料作依据（标注来源，不假装是事件 id）
            for r in self._collect_source_records(int(self.settings.ck_voice_baseline_max_files)):
                grams = _char_trigrams(str(r.get("text") or ""))
                if grams:
                    refs.append({"id": "record:" + str(r.get("relPath") or ""), "grams": grams})
        if not refs:
            return {
                "rate": None,
                "factualSentenceCount": len(factual),
                "mappedSentenceCount": 0,
                "unmappedFacts": [{"sentence": s[:120], "bestCoverage": None} for s in factual],
                "mappedEventIds": [],
                "coverageThreshold": float(self.settings.ck_event_map_min_coverage),
                "note": "文本含事实性断言，但内核无任何真实事件/记录依据，无法核验；如实返回 null，不填默认值。",
            }

        threshold = float(self.settings.ck_event_map_min_coverage)
        mapped = 0
        unmapped: list[dict] = []
        mapped_ids: list[str] = []
        for sentence in factual:
            grams = _char_trigrams(sentence)
            best, best_id = 0.0, None
            if grams:
                for ref in refs:
                    coverage = len(grams & ref["grams"]) / len(grams)
                    if coverage > best:
                        best, best_id = coverage, ref["id"]
            if best >= threshold:
                mapped += 1
                if best_id:
                    mapped_ids.append(best_id)
            else:
                unmapped.append({"sentence": sentence[:120], "bestCoverage": round(best, 3)})
        return {
            "rate": round(mapped / len(factual), 3),
            "factualSentenceCount": len(factual),
            "mappedSentenceCount": mapped,
            "unmappedFacts": unmapped,
            "mappedEventIds": list(dict.fromkeys(mapped_ids))[:20],
            "coverageThreshold": threshold,
            "note": "按字符 3-gram 与真实事件/记录语料的最大覆盖率机械判定，非 LLM 自评；未映射句已逐条列出供核查。",
        }

    @staticmethod
    def _voice_distance(text: str, payload: dict) -> dict:
        """声纹统计距离：生成文本 vs 从真实语料**机械实测**的基线（设计稿 §2.4）。

        0 = 完全一致，1 = 最远。无基线时如实返回 None，绝不拿模型编的数值凑。
        """
        vm = payload.get("voice_model") or {}
        baseline = vm.get("measured_baseline")
        if not isinstance(baseline, dict) or baseline.get("measuredBy") != "mechanical":
            return {
                "distance": None, "similarity": None, "baseline": None, "current": None,
                "note": "内核无机械实测声纹基线（self-kb/records 无真实记录语料），该项不可测；如实返回 null。",
            }
        current = _raw_voice_stats(text)
        if current["sentenceCount"] == 0:
            return {
                "distance": None, "similarity": None, "baseline": baseline, "current": None,
                "note": "被校验文本无有效句子，声纹距离不可测；如实返回 null。",
            }
        try:
            diffs = (
                _rel_diff(current["lenVar"], float(baseline.get("lenVar") or 0)),
                _rel_diff(current["commaDensity"], float(baseline.get("commaDensity") or 0)),
                _rel_diff(current["shortRatio"], float(baseline.get("shortRatio") or 0)),
            )
        except (TypeError, ValueError):
            return {
                "distance": None, "similarity": None, "baseline": baseline, "current": current,
                "note": "基线字段损坏，无法计算距离；如实返回 null。",
            }
        distance = round(max(0.0, min(1.0, sum(diffs) / len(diffs))), 3)
        return {
            "distance": distance,
            "similarity": round(1.0 - distance, 3),
            "baseline": baseline,
            "current": {
                "lenVar": round(current["lenVar"], 3),
                "commaDensity": round(current["commaDensity"], 5),
                "shortRatio": round(current["shortRatio"], 4),
            },
            "note": "三个统计维度取对称相对差异后求均值，全部为机械实测值，非模型生成、非 AI 自评。",
        }

    def _voice_metrics(self, text: str, payload: dict) -> dict:
        """纯机械：句长方差 / 逗号连珠密度 / 短句占比 / 禁忌词命中 / 标志表达命中。不调用 LLM。"""
        stats = _raw_voice_stats(text)
        n = stats["sentenceCount"]
        if n == 0:
            return {"score": 0.0, "sentenceCount": 0, "avgLen": 0, "lenVar": 0,
                    "commaDensity": 0.0, "shortRatio": 0.0, "forbiddenHits": [],
                    "signatureHits": [], "note": "空文本"}
        sentences = [s for s in re.split(r"[。！？!?\n]", text) if s.strip()]
        avg = sum(len(s) for s in sentences) / n
        vm = payload.get("voice_model") or {}
        forbidden = [w for w in (vm.get("forbidden_words") or []) if w and w in text]
        sig = [w for w in (vm.get("signature_expressions") or []) if w and w in text]
        s = self.settings
        var_score = min(1.0, stats["lenVar"] / float(s.ck_voice_var_cap))
        comma_score = min(1.0, stats["commaDensity"] / float(s.ck_voice_comma_density_cap))
        short_score = min(1.0, stats["shortRatio"] / float(s.ck_voice_short_ratio_cap))
        penalty = float(s.ck_voice_forbidden_penalty) * len(forbidden)
        mech = max(0.0, (var_score + comma_score + short_score) / 3 - penalty)
        return {
            "score": round(mech, 3),
            "sentenceCount": n, "avgLen": round(avg, 1),
            "lenVar": round(stats["lenVar"], 1),
            "commaDensity": round(stats["commaDensity"], 4),
            "shortRatio": round(stats["shortRatio"], 3),
            "forbiddenHits": forbidden, "signatureHits": sig,
        }

    # ── 校准：他标"像/不像" → 回写约束 ───────────────────────────────
    def calibrate(self, text: str, like: bool, note: str = "") -> dict:
        kdir = Path(self.settings.self_kb_dir) / _KERNEL_DIRNAME
        kdir.mkdir(parents=True, exist_ok=True)
        entry = {
            "ts": _now(),
            "like": bool(like),
            "note": str(note or ""),
            "textHash": str(abs(hash(str(text)[:500]))),
        }
        log_path = kdir / _CALIB_LOG
        with log_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")

        constraint_added: str | None = None
        voice_added: dict | None = None
        if not like and str(note or "").strip():
            # 「不像」反馈同时回写：一条硬约束 + 声纹词表（禁忌词 / 标志表达）
            system = (
                ANTI_FABRICATION + "\n\n" +
                "用户反馈一段以他名义产出的文本「不像他」，并给出原因。请从**这次真实反馈**里"
                "提炼三项（没有就留空字符串，严禁发明）：\n"
                "1. constraint：**一条**客观硬约束（一句、可操作、违反即不像他），要抽象成规则而非复述原话。\n"
                "2. forbiddenWord：用户明确反感/不该出现的**一个**具体说法或词（没有则空串）。\n"
                "3. signatureExpression：用户指出本该有却缺失的**一个**标志表达（没有则空串）。\n\n"
                "只输出 JSON：{\"constraint\": \"...\", \"forbiddenWord\": \"...\", \"signatureExpression\": \"...\"}"
            )
            try:
                data, _ = self.engine.complete_json(
                    [ChatTurn("system", system),
                     ChatTurn("user", f"不像的原因：{note}\n\n被反馈的文本片段：{str(text)[:800]}")],
                    num_predict=400,
                )
                c = str(data.get("constraint") or "").strip()
                fw = str(data.get("forbiddenWord") or "").strip()
                se = str(data.get("signatureExpression") or "").strip()
                if c:
                    extra_path = kdir / _CALIB_EXTRA
                    arr: list[str] = []
                    if extra_path.exists():
                        try:
                            arr = json.loads(extra_path.read_text(encoding="utf-8") or "[]")
                        except Exception:
                            arr = []
                    arr.append(c)
                    extra_path.write_text(json.dumps(arr, ensure_ascii=False, indent=2), encoding="utf-8")
                    constraint_added = c
                if fw or se:
                    vpath = kdir / _CALIB_VOICE
                    vextra: dict = {}
                    if vpath.exists():
                        try:
                            vextra = json.loads(vpath.read_text(encoding="utf-8") or "{}")
                        except Exception:
                            vextra = {}
                    if not isinstance(vextra, dict):
                        vextra = {}
                    voice_added = {}
                    if fw:
                        arr = list(dict.fromkeys([*vextra.get("forbidden_words", []), fw]))
                        vextra["forbidden_words"] = arr
                        voice_added["forbiddenWord"] = fw
                    if se:
                        arr = list(dict.fromkeys([*vextra.get("signature_expressions", []), se]))
                        vextra["signature_expressions"] = arr
                        voice_added["signatureExpression"] = se
                    vpath.write_text(json.dumps(vextra, ensure_ascii=False, indent=2), encoding="utf-8")
            except ChatEngineError as exc:
                entry["constraintError"] = exc.message

        return {
            "logged": True,
            "like": bool(like),
            "constraintAdded": constraint_added,
            "voiceModelAdded": voice_added,
            "calibrationLog": str(log_path),
            "note": "unlike 且带原因时，已尝试提炼硬约束与声纹词表，并在下次 precipitate 折叠；"
                    "下次生成即应用（需重新 precipitate）。" if not like else
                    "like 仅记录正反馈，不改变内核；如需强化可多次校准同一偏向。",
        }

    # ── 个人画像：表面内容 + 内核，沉淀到个人知识库 ────────────────────
    _PROFILE_FILES = {
        "D": "10-事迹.md", "P": "20-过程.md", "G": "30-目标与结果.md",
        "T": "40-思考.md", "C": "50-认知.md", "E": "60-经验.md",
        "X": "70-坑.md", "Q": "80-原话.md",
    }
    _KERNEL_FILE = "90-认知内核.md"
    _OVERVIEW_FILE = "00-画像总览.md"

    def profile(self) -> dict:
        """个人画像全量读取：表面条目（八类）+ 内核算子 + 编译内核。

        真源是 self-kb 的 ck_entries / ck_operators / ck_kernel；
        个人画像文件只是投影。前端可视化与 CLI 创作都从这里取。
        """
        conn = self._db()
        try:
            entries = STORE.get_entries(conn)
            operators = STORE.get_operators(conn)
            kernel = STORE.get_kernel(conn)
            counts = STORE.entry_counts(conn)
            op_status = STORE.operator_counts(conn)
        finally:
            conn.close()
        by_cat: dict[str, list[dict]] = {c: [] for c in STORE.PROFILE_CATEGORIES}
        for e in entries:
            by_cat.setdefault(str(e["category"]), []).append(e)
        return {
            "categories": [
                {"code": c, "label": label, "count": int(counts.get(c, 0)),
                 "entries": [
                     {"entryNo": int(e["entry_no"] or 0), "title": str(e["title"]),
                      "content": str(e["content"]), "quote": str(e.get("quote") or ""),
                      "date": str(e.get("date") or ""), "tool": str(e.get("tool") or ""),
                      "sourceRef": str(e.get("source_ref") or ""), "origin": str(e.get("origin") or "")}
                     for e in by_cat.get(c, [])
                 ]}
                for c, label in STORE.PROFILE_CATEGORIES.items()
            ],
            "totalEntries": len(entries),
            "operatorsByStatus": op_status,
            "kernel": ({"version": int(kernel["version"]),
                        "contextBlock": context_block(kernel["payload"])} if kernel else None),
            "profileDir": str(Path(self.settings.profile_kb_dir)),
            "note": ("真源 self-kb（ck_entries/ck_operators），本目录为投影；"
                     "手工输入走 self add / 前端输入，写库后自动重投影。"),
        }

    def add_entry(self, category: str, title: str, content: str,
                  quote: str = "", date: str = "") -> dict:
        """手动输入一条表面条目（他自己也能往画像里写）。写库后重投影到个人画像。"""
        cat = str(category or "").strip().upper()
        if cat not in STORE.PROFILE_CATEGORIES:
            raise ChatEngineError(
                "CKD003",
                f"category 必须在 {list(STORE.PROFILE_CATEGORIES)} 之内（{STORE.PROFILE_CATEGORIES}）",
            )
        title = str(title or "").strip()
        content = str(content or "").strip()
        if not title or not content:
            raise ChatEngineError("CKD003", "手动条目必须有非空 title 与 content。")
        conn = self._db()
        try:
            ids = STORE.upsert_entries(conn, [{
                "category": cat, "title": title, "content": content,
                "quote": str(quote or "").strip(), "date": str(date or "").strip(),
                "tool": "manual", "source_ref": "self-add", "origin": "manual",
            }])
        finally:
            conn.close()
        sync = self.sync_profile()
        return {"entryId": ids[0] if ids else None, "category": cat,
                "syncedFiles": sync["written"], "totalEntries": sync["totalEntries"]}

    def sync_profile(self) -> dict:
        """把 ck_entries + ck_operators + 内核投影到个人知识库的个人画像目录。

        两层都沉淀：八类表面分册（事迹/过程/目标/思考/认知/经验/坑/原话）+
        认知内核（8 类算子 + 装载指令）——内核是 AI 学得像他的关键。
        幂等：每次全量重投影；真源在 self-kb 表，文件丢了/脏了重跑一次即恢复。
        """
        conn = self._db()
        try:
            entries = STORE.get_entries(conn)
            operators = STORE.get_operators(conn)
            kernel = STORE.get_kernel(conn)
            counts = STORE.entry_counts(conn)
        finally:
            conn.close()

        root = Path(self.settings.profile_kb_dir)
        root.mkdir(parents=True, exist_ok=True)
        now = _now()
        written: list[str] = []

        # 八类表面分册
        for cat, label in STORE.PROFILE_CATEGORIES.items():
            items = [e for e in entries if str(e["category"]) == cat]
            lines = [
                f"# 个人画像 · {label}（{cat}）", "",
                f"> 条数 {len(items)} · 最后同步 {now}",
                "> 真源 self-kb（ck_entries）；手工输入走 `self add`，勿直接改本文件（会被重投影覆盖）。",
                "",
            ]
            for e in items:
                no = int(e["entry_no"] or 0)
                lines.append(f"### {cat}-{no:03d} · {e['title']}")
                lines.append("")
                lines.append(str(e["content"]))
                lines.append("")
                meta = [f"性质：{'手动输入' if str(e.get('origin')) == 'manual' else '蒸馏'}"]
                if e.get("quote"):
                    meta.append(f"原话：「{e['quote']}」")
                if e.get("date"):
                    meta.append(f"日期：{e['date']}")
                meta.append(f"来源：{e.get('tool') or '—'} · {e.get('source_ref') or '—'}")
                lines.append("- " + " ｜ ".join(meta))
                lines.append("")
            path = root / self._PROFILE_FILES[cat]
            path.write_text("\n".join(lines), encoding="utf-8")
            written.append(str(path))

        # 内核分册（AI 学得像他的关键）
        kernel_lines = [
            "# 认知内核（装载即按他的逻辑运转）", "",
            f"> 最后同步 {now} · 来源算子 {len(operators)} 条"
            f"（established {sum(1 for o in operators if o['status'] == 'established')}"
            f" / pending {sum(1 for o in operators if o['status'] == 'pending')}）",
            "",
        ]
        if kernel:
            payload = kernel["payload"]
            kernel_lines += [
                f"> 内核版本 v{int(kernel['version'])} · 生成口径「零检索」：装载下面的指令，不翻他的原话。",
                "",
                "## 装载指令（context_block）", "",
                context_block(payload),
                "",
            ]
        else:
            kernel_lines += ["（尚未编译内核：先 `self distill` 抽算子，再 `self precipitate`。）", ""]
        kernel_lines.append("## 八类认知算子")
        kernel_lines.append("")
        if operators:
            for otype, label in P.OPERATOR_TYPES:
                ops = [o for o in operators if str(o["type"]) == otype]
                if not ops:
                    continue
                kernel_lines.append(f"### {label}")
                for o in ops:
                    kernel_lines.append(
                        f"- {o['rule']}（锚 {len(o['event_anchor_ids'])} 事件 · {o['status']}）"
                    )
                kernel_lines.append("")
        else:
            kernel_lines += ["（暂无算子。）", ""]
        kpath = root / self._KERNEL_FILE
        kpath.write_text("\n".join(kernel_lines), encoding="utf-8")
        written.append(str(kpath))

        # 总览
        total = len(entries)
        overview = [
            "# 个人画像 · 总览", "",
            f"> 最后同步 {now} ｜ 表面条目 {total} 条 ｜ 内核算子 {len(operators)} 条",
            "",
            "| 分册 | 类别 | 条数 |",
            "|---|---|---:|",
        ]
        for cat, label in STORE.PROFILE_CATEGORIES.items():
            overview.append(f"| [{self._PROFILE_FILES[cat]}]({self._PROFILE_FILES[cat]}) | {label}（{cat}） | {int(counts.get(cat, 0))} |")
        overview += [
            f"| [{self._KERNEL_FILE}]({self._KERNEL_FILE}) | 认知内核 | {len(operators)} |",
            "",
            "## 数据来源与纪律",
            "",
            "- 输入（只读自动消费）：个人知识库（本目录上一级）+ AI 工具会话记忆/记录蒸馏账本 + 6 工具行为信号；",
            "- 产出（只写 self-kb 真源 + 本画像投影）：绝不回写输入资料；",
            "- 真源：`self-kb/self_kb.db` 的 ck_entries / ck_operators / ck_kernel；本目录任何文件丢失/改坏，重跑一次 sync 即恢复；",
            "- 手工输入：`self add --category C --title ... --content ...`（或前端输入框），写库后自动重投影；",
            "- 事件锚定铁律：内核算子挂 ≥3 个真实事件才 established；",
            "- AI 创作：`self write --topic 任意题目` 装载本内核零检索生成，机械闸门把关。",
        ]
        opath = root / self._OVERVIEW_FILE
        opath.write_text("\n".join(overview), encoding="utf-8")
        written.append(str(opath))

        return {
            "profileDir": str(root),
            "written": written,
            "totalEntries": total,
            "entriesByCategory": counts,
            "operators": len(operators),
            "kernelVersion": int(kernel["version"]) if kernel else None,
            "syncedAt": now,
        }

    # ── 状态聚合（前端首屏）──────────────────────────────────────────
    def get_state(self) -> dict:
        conn = self._db()
        try:
            by_status = STORE.operator_counts(conn)
            by_type = STORE.count_by_type(conn)
            krow = STORE.get_kernel(conn)
            event_total = conn.execute("SELECT COUNT(*) FROM ck_events").fetchone()[0]
            entry_origins = STORE.entry_origin_counts(conn)
        finally:
            conn.close()
        # 首屏只读缓存：全量扫描 6 个巨型工具目录实测可达分钟级，
        # 必须留给显式 self scan，否则每次首屏 /state 都会把页面挂住。
        cache = self._read_scan_cache()
        scan_pending = cache is None
        if cache:
            tools = cache["tools"]
            scanned_at = cache.get("scannedAt")
        else:
            # 「未扫描」≠「零命中」，如实标 unknown + scanPending，不伪装成无数据
            tools = {
                tool: {"hits": 0, "parseErrors": 0, "yieldTier": "unknown",
                       "expectedTier": SCAN.EXPECTED_YIELD.get(tool, "low"), "roots": []}
                for tool in self.settings.agent_scan_roots
            }
            scanned_at = None
        record_count = SCAN.count_records(self.settings)
        sources = SCAN.personal_kb_summary(self.settings)
        has_sources = record_count > 0 or int(sources.get("personalFileCount", 0)) > 0 or (
            not scan_pending and any(int(r.get("hits", 0)) > 0 for r in tools.values())
        )
        return {
            "recordCount": record_count,
            "inputSources": sources,
            "tools": tools,
            "scanPending": scan_pending,
            "scannedAt": scanned_at,
            "eventTotal": int(event_total),
            "entryOrigins": {
                "manual": int(entry_origins.get("manual", 0)),
                "distill": int(entry_origins.get("distill", 0)),
                "total": int(sum(entry_origins.values())),
            },
            "operatorsByStatus": by_status,
            "operatorsByType": by_type,
            "kernel": ({"version": int(krow["version"]), "createdAt": krow["created_at"]} if krow else None),
            "eventAnchorMin": int(self.settings.ck_event_anchor_min),
            "readiness": {
                "hasRecordsOrSessions": has_sources,
                "hasEstablished": int(by_status.get("established", 0)) > 0,
                "hasKernel": krow is not None,
            },
            "note": (
                "尚未执行扫描：命中数显示为「未扫描」而非零命中；点「扫描智能体数据」生成缓存。"
                if scan_pending else
                f"读取扫描缓存（{scanned_at}）；需要刷新请重新执行扫描。"
            ),
        }


__all__ = ["CognitiveKernelService", "context_block"]
