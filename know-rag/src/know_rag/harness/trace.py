"""trace 的结构化落盘与聚合（阶段 8 gate 4；也是阶段 8.5 replay 的地基）。

为什么是 JSONL 而不是 print 拼接：回放要还原「当时真发了什么」（config 快照、
模板版本、召回集合），文本日志没法逐字段复核——03 手册阶段 8.5 的坑原文
「别把 trace 存成 print 拼接文本」。这里先落结构化记录，8.5 的 replay/stats
都在这份数据上工作，两阶段共用一个口径。

为什么聚合接口要先于真机数字存在：可观测性的实证不是「接了个监控名词」，
是「一条命令能报出拒答率/非法引用率/平均召回块数/p95，并按提示词版本分组」。
这个接口的每个字段都是 /ask 链路真实落下来的，聚合不许有自己的口径——
每一列都能用 trace 文件手算对上（8.5 gate 7）。

口径注释（写死，不许事后解释）：
- 「拒答率」在运行时 trace 里是**拒答占比**（refused/n），没有 gold 标注，
  不含「拒得对不对」的正确率语义——那是 eval-answer 里对着 gold 算的两方向数。
- 「非法引用率」按返回给用户的文本算（citations_post 越界计数）——运行时
  用户看到什么才算什么；原始输出的 X 暴露面在 eval 侧的对照表里。
- p95 用最近邻秩（nearest-rank）：样本小的时候插值分位数会编出没发生过的数。
"""

from __future__ import annotations

import json
import math
from dataclasses import asdict, dataclass, field
from pathlib import Path

import structlog

log = structlog.get_logger("trace")

SIX_SPANS: tuple[str, ...] = (
    "retrieve_ms",
    "fuse_ms",
    "rerank_ms",
    "assemble_ms",
    "generate_ms",
    "validate_ms",
)
"""六段 span（06 文档口径：召回/融合/精排/拼装/生成/引用校验）。
**六个键必须齐全**——某一档没跑某段就记 0.0（这是实测：「这段耗时为零」），
缺键才是观测故障。聚合端 ensure_spans 会把缺键当错误抛，不许留空。"""


def ensure_spans(spans: dict[str, float]) -> dict[str, float]:
    """落盘前的六段完整性检查（gate 1：缺字段直接报错而不是留空）。"""
    missing = [k for k in SIX_SPANS if k not in spans]
    if missing:
        raise ValueError(f"trace spans 缺段：{missing}（六段必须齐全，没跑的段记 0.0）")
    return {k: float(spans[k]) for k in SIX_SPANS}


def messages_hash(messages: list[dict[str, str]]) -> str:
    """replay 的对账依据：对**当时真发的消息序列**算 sha256。
    序列化是确定性的（定长分隔符 + ensure_ascii=False）——同样的消息
    两次算哈希必须同值，否则「一致」两个字没有意义。"""
    import hashlib

    payload = "\x1e".join(f"{m['role']}\x1f{m['content']}" for m in messages)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


@dataclass
class TraceRecord:
    """一次问答的完整留痕。扁平字段（不嵌套）——聚合和手算都以「一行一题」进行，
    嵌套结构会让两种读者都要写解包逻辑。spans 留给 8.5 的六段计时。"""

    trace_id: str
    ts: str  # ISO 时间戳，落盘时刻
    kb_id: int
    question: str
    route: str  # bm25 | hybrid | vector
    prompt_name: str
    prompt_version: int
    retrieved_ids: list[str] = field(default_factory=list)  # 8.5 replay 的「召回集合」证据
    n_materials: int = 0
    answer: str = ""
    refused: bool = False
    action: str = "keep"  # keep | strip | refuse
    citations_raw: list[int] = field(default_factory=list)
    citations_post: list[int] = field(default_factory=list)
    # 「有材料但一条合法引用都没落进答案」。老记录没这个键，load_all 按 known 过滤后
    # 取默认值 False——所以这个率值只对 2026-10-19 之后的记录有意义，别拿它回溯历史。
    citation_missing: bool = False
    usage_prompt_tokens: int = 0
    usage_completion_tokens: int = 0
    elapsed_ms: float = 0.0
    error: str | None = None
    spans: dict[str, float] = field(default_factory=dict)
    # ── 8.5 replay 的三件证据（config 快照 / 模板版本 / 召回集合）────────
    messages: list[dict[str, str]] = field(default_factory=list)  # 当时真发的消息（脱敏后）
    messages_hash: str = ""  # 对上面这串字节算的 sha256，replay 时重算对账
    config_snapshot: dict[str, object] = field(default_factory=dict)
    # ── guardrails 的命中留痕（剥了什么要可见可查）──────────────────────
    injection_hits: dict[str, int] = field(default_factory=dict)
    redaction_hits: dict[str, int] = field(default_factory=dict)


class TraceStore:
    """JSONL 追加写。坏行**跳过并计数**，不抛——trace 是观测面，观测面
    自己坏了不该打断业务；但坏行数必须报出来，静默丢记录就是假绿。"""

    def __init__(self, root: Path | str) -> None:
        self._root = Path(root)
        self._root.mkdir(parents=True, exist_ok=True)

    @property
    def path(self) -> Path:
        return self._root / "traces.jsonl"

    def append(self, rec: TraceRecord) -> None:
        line = json.dumps(asdict(rec), ensure_ascii=False)
        with self.path.open("a", encoding="utf-8") as f:
            f.write(line + "\n")

    def load_all(self) -> tuple[list[TraceRecord], int]:
        """返回（记录列表, 坏行数）。坏行只在日志里 warn，聚合报表头部要带上它。"""
        if not self.path.exists():
            return [], 0
        records: list[TraceRecord] = []
        bad = 0
        for line in self.path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            try:
                obj = json.loads(line)
                known = set(TraceRecord.__dataclass_fields__)
                # 未知的键跳过不炸：trace 格式加字段时旧读法仍能读旧文件（前向兼容），
                # 缺了必填字段才当坏行计数
                records.append(TraceRecord(**{k: v for k, v in obj.items() if k in known}))
            except (json.JSONDecodeError, TypeError) as exc:
                bad += 1
                log.warn("trace.bad_line", cause=str(exc))
        return records, bad


def _p95(values: list[float]) -> float:
    """最近邻秩 p95：ceil(0.95n)-1 下标。空样本返回 nan。"""
    if not values:
        return float("nan")
    s = sorted(values)
    idx = max(0, math.ceil(0.95 * len(s)) - 1)
    return s[idx]


def _illegal_post(rec: TraceRecord) -> bool:
    return any(c < 1 or c > rec.n_materials for c in rec.citations_post)


@dataclass
class PromptAgg:
    """一个提示词版本的聚合行。每个字段都能从 traces.jsonl 手算复核。"""

    prompt_name: str
    prompt_version: int
    n: int = 0
    errors: int = 0
    refused_rate: float = float("nan")  # 拒答占比（无 gold，不含正确率语义）
    illegal_rate: float = float("nan")  # 返回文本侧的非法引用占比
    # 有材料、且没拒答，但答案里一条合法引用都没有——「有答案」不等于「有依据的答案」。
    # 分母只算 answered（非拒答且 n_materials>0）：拒答本来就不该有引用，混进来会稀释。
    missing_citation_rate: float = float("nan")
    avg_n_materials: float = float("nan")
    p95_elapsed_ms: float = float("nan")
    total_completion_tokens: int = 0


def aggregate(records: list[TraceRecord]) -> list[PromptAgg]:
    """按（提示词名, 版本）分组聚合。错误行不计入率值的分母——
    链路故障不是模型行为，混进分母会把拒答率往没发生的方向稀释。"""
    groups: dict[tuple[str, int], list[TraceRecord]] = {}
    for r in records:
        groups.setdefault((r.prompt_name, r.prompt_version), []).append(r)

    out: list[PromptAgg] = []
    for (name, version), rows in sorted(groups.items()):
        ok = [r for r in rows if r.error is None]
        agg = PromptAgg(
            prompt_name=name,
            prompt_version=version,
            n=len(rows),
            errors=len(rows) - len(ok),
        )
        if ok:
            answered = [r for r in ok if not r.refused and r.n_materials > 0]
            agg.refused_rate = sum(1 for r in ok if r.refused) / len(ok)
            agg.illegal_rate = sum(1 for r in ok if _illegal_post(r)) / len(ok)
            agg.missing_citation_rate = (
                sum(1 for r in answered if r.citation_missing) / len(answered)
                if answered
                else float("nan")
            )
            agg.avg_n_materials = sum(r.n_materials for r in ok) / len(ok)
            agg.p95_elapsed_ms = _p95([r.elapsed_ms for r in ok])
            agg.total_completion_tokens = sum(r.usage_completion_tokens for r in ok)
        out.append(agg)
    return out


def render(aggs: list[PromptAgg], *, bad_lines: int = 0) -> str:
    lines = ["# trace 聚合（gate 4：按提示词版本分组）", ""]
    if bad_lines:
        lines.append(f"坏行 {bad_lines} 条（已跳过并计数，不进聚合）")
        lines.append("")
    lines.append(
        "| 提示词版本 | 题数 | 失败 | 拒答占比 | 非法引用率 | 无引用回答占比 "
        "| 平均召回块数 | p95 耗时 ms | 输出 token |"
    )
    lines.append("|---|---|---|---|---|---|---|---|---|")
    for a in aggs:
        lines.append(
            f"| {a.prompt_name}_v{a.prompt_version} | {a.n} | {a.errors} | "
            f"{_fmt(a.refused_rate)} | {_fmt(a.illegal_rate)} | {_fmt(a.missing_citation_rate)} | "
            f"{_fmt(a.avg_n_materials)} | "
            f"{_fmt(a.p95_elapsed_ms)} | {a.total_completion_tokens} |"
        )
    lines.append("")
    lines.append(
        "> 口径：拒答占比无 gold 标注，不含「拒得对不对」；非法引用率按返回给用户的文本算；"
        "无引用回答占比的分母是「没拒答且确实带进了材料」的记录（拒答本来就不该有引用，"
        "混进分母会把率值稀释）；p95 为最近邻秩。每一列都可用 traces.jsonl 手算复核——"
        "聚合没有自己的口径。"
    )
    return "\n".join(lines) + "\n"


def _fmt(v: float) -> str:
    if v != v:  # nan
        return "—"
    return f"{v:.3f}" if abs(v) <= 1000 else f"{v:.0f}"


def _p50(values: list[float]) -> float:
    if not values:
        return float("nan")
    s = sorted(values)
    return s[max(0, math.ceil(0.50 * len(s)) - 1)]


def span_stats(records: list[TraceRecord]) -> dict[str, tuple[float, float]]:
    """六段各自的 (p50, p95)。错误行与缺行不计——故障不是某段变慢。"""
    ok = [r for r in records if r.error is None]
    out: dict[str, tuple[float, float]] = {}
    for span in SIX_SPANS:
        vals = [r.spans[span] for r in ok if span in r.spans]
        out[span] = (_p50(vals), _p95(vals))
    return out


def render_stats(records: list[TraceRecord], *, bad_lines: int = 0) -> str:
    """`cli stats` 的报表体（8.5）：四个率值 + 六段 p50/p95。
    误拒率刻意不出现在这里：它需要 gold 标注，运行时 trace 没有——
    那个数在 eval-answer 的对照表里，混进来就是两个口径互相污染。"""
    ok = [r for r in records if r.error is None]
    lines = ["# 运行时统计（cli stats）", ""]
    if bad_lines:
        lines.append(f"坏行 {bad_lines} 条（已跳过并计数）")
        lines.append("")
    if not ok:
        lines.append("没有可用记录。")
        return "\n".join(lines) + "\n"
    lines.append(f"| 记录数（可用） | {len(ok)} |")
    lines.append(f"| 失败数 | {len(records) - len(ok)} |")
    empty_recall = sum(1 for r in ok if r.n_materials == 0) / len(ok)
    lines.append(f"| 空召回率（n_materials=0 占比） | {_fmt(empty_recall)} |")
    refuse_rate = sum(1 for r in ok if r.refused) / len(ok)
    lines.append(f"| 拒答占比（无 gold，不含正确率语义） | {_fmt(refuse_rate)} |")
    cited = [r for r in ok if r.citations_post]
    illegal = sum(1 for r in cited if _illegal_post(r)) / len(cited) if cited else float("nan")
    lines.append(f"| 非法引用率（返回文本侧） | {_fmt(illegal)} |")
    answered = [r for r in ok if not r.refused and r.n_materials > 0]
    missing_rate = (
        sum(1 for r in answered if r.citation_missing) / len(answered)
        if answered
        else float("nan")
    )
    lines.append(f"| 无引用回答占比（分母=未拒答且有材料） | {_fmt(missing_rate)} |")
    lines.append(f"| 平均召回块数 | {_fmt(sum(r.n_materials for r in ok) / len(ok))} |")
    inj = sum(sum(r.injection_hits.values()) for r in ok)
    red = sum(sum(r.redaction_hits.values()) for r in ok)
    lines.append(f"| 注入样文本命中块数 | {inj} |")
    lines.append(f"| 脱敏命中次数 | {red} |")
    lines.append("")
    lines.append("误拒率需要 gold 标注，不在运行时口径里——见 eval-answer 对照表。")
    lines.append("")
    lines.append("| span | p50 ms | p95 ms |")
    lines.append("|---|---|---|")
    for span, (p50, p95) in span_stats(records).items():
        lines.append(f"| {span} | {_fmt(p50)} | {_fmt(p95)} |")
    lines.append("")
    lines.append("> 每一格都能用 traces.jsonl 手算复核——聚合没有自己的口径（8.5 gate 7）。")
    return "\n".join(lines) + "\n"
