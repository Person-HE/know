# ⚠ 本文件是 AI 代写的**参考答案**：rag_v1 → rag_v2 的对照实验**设计**是本人的手写目标
# （03 手册阶段 7 的「你写」项）。跑真机数字前，先读 `设计对照实验要裁的几件事` 一节。
"""答案侧评测：同一份 gold、同一条检索，只换提示词版本，产出 gate 2/3/4 的数。

为什么它不能塞进 runner.py：检索评测（runner）一次检索出全部指标，提示词根本不在
场；而「改提示词后历史数字作废」这个阶段 7 的核心命题，要实证就必须让**检索不动、
提示词动**——同一题两次装配两次生成，两张表并排。混在检索评测里，变量就脏了。

四张 gate 的数各从哪来（口径先写死，跑出来不许事后解释）：
- gate 3「recall 不变」：本模块逐题把检索命中 id 记下来，跨版本逐条比对；
  检索相同则 recall 天然相同——所以这里的检查是**证明变量被控制住了**，
  而不是又一个 recall 数字。
- gate 3「忠实度变化」：字面支撑率代理——答案里每个被引句对被引块的
  3-gram containment（与卡 15 同一把 shingles 尺子）。**这是代理不是语义蕴含**，
  v2 要求「资料原文锚点」，代理正好卡在它要求的那件事上，所以两版的差有意义；
  绝对值没有意义，不许单看 v2 的数字说「忠实度高」。
- gate 2「非法引用率 X% → Y%」：X = 模型原始输出里含非法引用的回答占比；
  Y = 校验处理后返回给用户的文本里非法引用的占比。Y 在 strip/refuse 下
  **结构性为 0**——这正是与 TS 版（只 log.warn 照样返回）的区别所在，
  要报告的量是 X（暴露面）和它换来的代价（被剥离/拒答的比例）。
- gate 4「修复成本」：修复触发率 + 平均额外输出 token（来自
  `StructuredResult.extra_output_tokens`，精确值不是倍数估计）。

拒答正确率：可答题被判 answerable=false 是误拒，不可答题被判 true 是漏拒，
两个都报——只报「拒答正确率」一个数会把两类相反的错误合并成一个好看的均值。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Protocol

from know_rag.context.assemble import assemble_context
from know_rag.context.budget import KeptChunk
from know_rag.context.dedup import containment, shingles
from know_rag.domain.ports import ChatModel
from know_rag.domain.types import ChatMessage, TokenUsage
from know_rag.eval.dataset import GoldEntry
from know_rag.eval.metrics import recall_at_k
from know_rag.eval.runner import Retriever, mean_or_nan
from know_rag.prompts import registry
from know_rag.prompts.citations import extract_citation_numbers, validate_citations
from know_rag.prompts.schemas import RagAnswer, StructuredResult, complete_structured

# 被引句是否算「被资料字面支撑」的线。**未标定**：这个值先放 0.15 当占位，
# 真机跑完看分布再定（把分布直方图落进报表，标定依据就在表里，不靠拍脑袋）。
SUPPORT_CONTAINMENT_THRESHOLD = 0.15

_SENT = re.compile(r"[^。！？；\n]*[。！？；\n]?")


def _sentences(text: str) -> list[str]:
    return [s for s in _SENT.findall(text) if s.strip()]


@dataclass
class AnswerRow:
    """一题一个版本的完整记录。落盘时逐字段都是可复核的证据，不是只有均值。"""

    qid: str
    question: str
    expected_answerable: bool
    qtype: str
    retrieved_ids: list[str] = field(default_factory=list)  # gate 3 的变量控制证据
    n_materials: int = 0
    recall5: float = float("nan")
    recall10: float = float("nan")
    answerable_pred: bool | None = None  # None = 模型输出都没拿到（链路故障）
    refused: bool = False  # 模型自报不可答 或 引用校验回退拒答
    citations_raw: list[int] = field(default_factory=list)
    illegal_raw: list[int] = field(default_factory=list)
    citations_post: list[int] = field(default_factory=list)  # 处理后文本里剩的
    action: str = "keep"
    support_scores: list[float] = field(default_factory=list)  # 每个「合法被引句」的分
    attempts: int = 0
    repair_triggered: bool = False
    extra_output_tokens: int = 0
    output_tokens_total: int = 0
    error: str | None = None


@dataclass
class AnswerSummary:
    label: str  # 如 "rag_v1"
    n: int = 0
    errors: int = 0
    recall5: float = float("nan")
    recall10: float = float("nan")
    # gate 3 的另一半：两版检索是否真的一致，由比对函数另出，这里不带
    answers_with_citation: int = 0
    illegal_rate_raw: float = float("nan")  # X：原始输出含非法引用的回答占比
    illegal_rate_post: float = float("nan")  # Y：处理后的返回文本（strip/refuse 下结构性 0）
    stripped_or_refused: int = 0  # 为把 Y 压到 0 动过手的回答数（代价可见）
    support_mean: float = float("nan")
    support_rate: float = float("nan")  # 被引句中 containment ≥ 阈值的占比
    refusal_correct: float = float("nan")  # 不可答题被判拒
    over_refusal: float = float("nan")  # 可答题被误拒
    repair_rate: float = float("nan")
    avg_attempts: float = float("nan")
    extra_output_tokens_avg: float = float("nan")
    output_tokens_total: int = 0
    support_threshold: float = SUPPORT_CONTAINMENT_THRESHOLD


class AnswerChat(Protocol):
    """answer_eval 只需要 structured 这一件事；真模型与桩同形。

    `qid` 是评测侧合法携带的上下文（跑批知道这题是谁），给**脚本化桩**用的：
    真模型忽略它。协议不为桩加概念，只为「按题脚本」留一个实参位。
    """

    async def structured(
        self, messages: list[ChatMessage], *, qid: str = ""
    ) -> StructuredResult: ...


def structured_chat(chat: ChatModel, *, max_repairs: int | None = None) -> AnswerChat:
    """把 ChatModel 包成带修复回路的结构化出口（RagAnswer schema 在此绑定，
    eval 链路不关心别的 schema）。独立成函数是为了测试里能整体替换。

    参数类型写 `ChatModel`（domain/ports 的端口）而不是 object：object 在这里
    等于把「换模型不换评测代码」这条主张降级成一句注释——类型系统本来能替我们守住。
    """

    class _Adapter:
        async def structured(
            self, messages: list[ChatMessage], *, qid: str = ""
        ) -> StructuredResult:
            return await complete_structured(
                chat=chat,
                messages=messages,
                schema=RagAnswer,
                max_repairs=max_repairs,
            )

    return _Adapter()


async def run_answer_eval(
    entries: list[GoldEntry],
    *,
    retriever: Retriever,
    chat: AnswerChat,
    prompt_name: str = "rag",
    prompt_version: int,
    top_k: int = 10,
) -> list[AnswerRow]:
    """逐题：检索（与检索评测同一协议）→ 装配（问题先记账）→ 结构化生成 →
    引用校验（卡 19 第四步在此落地）→ 逐题留痕。单题失败落 error 行继续，
    理由同 runner：评测烧的是真机时间，跑一半挂了不该把已花的作废。
    修复次数上限不在本函数拍——它跟 `chat` 一起从 structured_chat() 进来，
    换档不换评测代码。"""
    prompt = registry.get(prompt_name, prompt_version)
    rows: list[AnswerRow] = []
    for e in entries:
        row = AnswerRow(qid=e.qid, question=e.question,
                        expected_answerable=e.expected_answerable, qtype=e.qtype)
        try:
            hits = await retriever.search(e.question, e.kb_id, top_k)
            row.retrieved_ids = [h.chunk_id for h in hits]
            relevant = set(e.relevant_chunk_ids)
            row.recall5 = recall_at_k(row.retrieved_ids, relevant, 5)
            row.recall10 = recall_at_k(row.retrieved_ids, relevant, 10)

            asm = assemble_context(
                question=e.question,
                hits=hits,
                system_prompt=prompt.system,
                prompt=prompt,
            )
            row.n_materials = len(asm.kept)
            result = await chat.structured(asm.messages, qid=e.qid)
            value = _as_rag_answer(result)
            row.attempts = result.attempts
            row.repair_triggered = result.repair_triggered
            row.extra_output_tokens = result.extra_output_tokens
            row.output_tokens_total = result.usage.completion_tokens

            raw_text = value.answer
            row.citations_raw = extract_citation_numbers(raw_text)
            report = validate_citations(raw_text, n_materials=row.n_materials)
            row.illegal_raw = report.illegal
            row.action = report.action
            row.citations_post = extract_citation_numbers(report.text)
            row.answerable_pred = value.answerable and report.action != "refuse"
            row.refused = (not value.answerable) or report.action == "refuse"
            row.support_scores = _support_scores(report.text, asm.kept)
        except Exception as exc:
            row.error = f"{type(exc).__name__}: {exc}"
        rows.append(row)
    return rows


def _as_rag_answer(result: StructuredResult) -> RagAnswer:
    if not isinstance(result.value, RagAnswer):  # pragma: no cover - 类型保险丝
        raise TypeError(f"schema 漂移：拿到 {type(result.value).__name__}")
    return result.value


def _support_scores(text: str, kept: list[KeptChunk]) -> list[float]:
    """每个「合法被引句」对它所引块的字面支撑分。

    句子切分按中文句读符；一句引多个编号时每个编号各记一分（同一句抄了
    两个块，每个块都得撑得住，不能因为其中一个块撑住就全句放行）。
    """
    kept_shingles = [shingles(k.text) for k in kept]
    scores: list[float] = []
    for sent in _sentences(text):
        for m in re.finditer(r"\[(\d{1,3})\]", sent):
            n = int(m[1])
            if not 1 <= n <= len(kept_shingles):
                continue  # 非法引用的支撑不计——它已经在校验层被剥了
            # 句尾标点是答案的排版不是内容：块里该处是「落库，」答案是「落库。」，
            # 不剥的话最后一个 3-gram 永远对不上，支撑分被排版扣 0.1（实测 0.9 的来源）。
            body = sent.replace(m[0], "").rstrip("。；！？，、 ")
            scores.append(containment(shingles(body), kept_shingles[n - 1]))
    return scores


def retrieve_ids_match(rows_a: list[AnswerRow], rows_b: list[AnswerRow]) -> tuple[bool, int]:
    """gate 3 的变量控制检查：两版逐题的检索命中 id 是否完全一致。
    返回（是否全一致，第一个分叉的题号）。分叉说明检索层被误动了，
    那这组对照整批作废——这条必须先于任何质量对比出结论。"""
    by_qid = {r.qid: r.retrieved_ids for r in rows_b}
    for i, r in enumerate(rows_a):
        if by_qid.get(r.qid) != r.retrieved_ids:
            return False, i
    return True, -1


def aggregate(rows: list[AnswerRow], *, label: str) -> AnswerSummary:
    ok = [r for r in rows if r.error is None]
    s = AnswerSummary(label=label, n=len(rows), errors=len(rows) - len(ok))
    answerable = [r for r in ok if r.expected_answerable]
    unanswerable = [r for r in ok if not r.expected_answerable]
    s.recall5 = mean_or_nan([r.recall5 for r in answerable])
    s.recall10 = mean_or_nan([r.recall10 for r in answerable])

    cited = [r for r in ok if r.citations_raw]
    s.answers_with_citation = len(cited)
    s.illegal_rate_raw = (
        sum(1 for r in cited if r.illegal_raw) / len(cited) if cited else float("nan")
    )
    cited_post = [r for r in ok if r.citations_post]
    s.illegal_rate_post = (
        sum(1 for r in cited_post if any(c not in range(1, r.n_materials + 1)
                                         for c in r.citations_post))
        / len(cited_post)
        if cited_post
        else float("nan")
    )
    s.stripped_or_refused = sum(1 for r in ok if r.action in ("strip", "refuse"))

    sup = [x for r in ok for x in r.support_scores]
    s.support_mean = mean_or_nan(sup)
    s.support_rate = (
        sum(1 for x in sup if x >= s.support_threshold) / len(sup) if sup else float("nan")
    )

    s.refusal_correct = (
        sum(1 for r in unanswerable if r.refused) / len(unanswerable)
        if unanswerable
        else float("nan")
    )
    s.over_refusal = (
        sum(1 for r in answerable if r.refused) / len(answerable) if answerable else float("nan")
    )

    s.repair_rate = sum(1 for r in ok if r.repair_triggered) / len(ok) if ok else float("nan")
    s.avg_attempts = mean_or_nan([float(r.attempts) for r in ok])
    s.extra_output_tokens_avg = mean_or_nan([float(r.extra_output_tokens) for r in ok])
    s.output_tokens_total = sum(r.output_tokens_total for r in ok)
    return s


def render_comparison(
    summaries: list[AnswerSummary],
    *,
    retrieval_match: tuple[bool, int],
    config: dict[str, object],
    note: str = "",
) -> str:
    """两张表并排的报表。README 级纪律：v1/v2 各自的行都在，谁也不覆盖谁。"""
    lines: list[str] = []
    lines.append("# 答案侧对照评测（提示词版本 A/B）")
    lines.append("")
    lines.append("## 设计对照实验要裁的几件事（真机跑之前必须先裁定）")
    lines.append("")
    lines.append("1. gold 用哪份、要不要只取 verified=true 的子集（草稿题的数字只能自比）。")
    lines.append("2. 支撑率阈值（当前占位 0.15）与拒答策略（strip/refuse）要不要随版本变——")
    lines.append("   **不许随版本变**，那是第二个变量。")
    lines.append("3. 温度固定 0.0；每题只跑一次，重复方差的成本先不付，写进结论的限定语。")
    lines.append("4. 「忠实度」是字面支撑代理。语义级判卷要另请 judge 模型，本轮不做，")
    lines.append("   结论里必须带着这句话。")
    lines.append("")
    if retrieval_match[0]:
        lines.append("- 检索变量控制：一致")
    else:
        lines.append(
            f"- 检索变量控制：分叉（第 {retrieval_match[1] + 1} 题），本批对照作废"
        )
    lines.append(f"- 配置：{config}")
    if note:
        lines.append(f"- 备注：{note}")
    lines.append("")
    header = (
        "| 指标 | " + " | ".join(s.label for s in summaries) + " |"
    )
    lines.append(header)
    lines.append("|" + "---|" * (len(summaries) + 1))

    def row(name: str, field_name: str) -> str:
        vals = " | ".join(_fmt(getattr(s, field_name)) for s in summaries)
        return f"| {name} | {vals} |"

    lines.append(row("题数 / 失败", "n"))
    lines.append(row("recall@5（检索侧，应两版相同）", "recall5"))
    lines.append(row("recall@10（同上）", "recall10"))
    lines.append(row("带引用的回答数", "answers_with_citation"))
    lines.append(row("非法引用率（原始输出，gate 2 的 X）", "illegal_rate_raw"))
    lines.append(row("非法引用率（返回给用户，应为 0）", "illegal_rate_post"))
    lines.append(row("被剥离/拒答回答数（代价）", "stripped_or_refused"))
    lines.append(row("字面支撑率均值（代理）", "support_mean"))
    lines.append(row("支撑句占比（≥ 阈值，未标定）", "support_rate"))
    lines.append(row("不可答题拒答正确率", "refusal_correct"))
    lines.append(row("可答题误拒率", "over_refusal"))
    lines.append(row("修复触发率（gate 4）", "repair_rate"))
    lines.append(row("平均 attempts", "avg_attempts"))
    lines.append(row("平均额外输出 token（修复轮）", "extra_output_tokens_avg"))
    lines.append(row("输出 token 总量", "output_tokens_total"))
    lines.append("")
    lines.append(
        f"> 口径提醒：非法引用率 post 在 strip/refuse 策略下结构性为 0——这是校验机制"
        "在兜底，不是模型变乖；报告的重点是 X 与代价栏。支撑率是字面支撑代理，"
        "不是语义忠实度；语义级判卷要另请 judge，本轮不做。"
    )
    return "\n".join(lines) + "\n"


def _fmt(v: object) -> str:
    if isinstance(v, float):
        if v != v:  # nan
            return "—"
        return f"{v:.3f}" if abs(v) <= 1000 else f"{v:.0f}"
    return str(v)


class CannedChat:
    """桩模型：只验机制，不产对外数字。

    拒答按 qid 脚本（`refusal_qids`），不靠猜问题文本——「不可答」是标注里的
    事实，不是桩能从字面推断的东西。输出不抄资料正文：语料里有代码块，
    抄进 JSON 字符串就是控制字符炸弹（桩首版实测撞上）。
    质量列在 stub 档没有意义，报表必须带标注。
    """

    def __init__(self, *, with_illegal: bool = True, refusal_qids: set[str] | None = None) -> None:
        self.with_illegal = with_illegal
        self.refusal_qids = refusal_qids or set()
        self.calls = 0

    async def structured(
        self, messages: list[ChatMessage], *, qid: str = ""
    ) -> StructuredResult:
        self.calls += 1
        q = messages[-1].content
        if qid in self.refusal_qids:
            payload = '{"answerable": false, "answer": "资料不足以回答", "citations": []}'
            usage = TokenUsage(prompt_tokens=100, completion_tokens=15, total_tokens=115)
        else:
            # 只回声**问题文本**（【问题】段）。桩的答案不承载内容语义，
            # 支撑率列在 stub 档没有意义，报表已标注。
            question = q.split("【问题】")[-1]
            qsafe = " ".join(question.split()).replace('"', "'")[:30]
            extra = "另见 [99]。" if self.with_illegal else ""
            payload = (
                f'{{"answerable": true, "answer": "关于{qsafe}，据资料 [1] 有对应说明。{extra}", '
                f'"note": "stub", "citations": [1]}}'
            )
            usage = TokenUsage(prompt_tokens=100, completion_tokens=30, total_tokens=130)
        from know_rag.prompts.schemas import extract_json_block

        return StructuredResult(
            value=RagAnswer.model_validate_json(extract_json_block(payload)),
            attempts=1,
            repair_triggered=False,
            usage=usage,
            raw=payload,
            attempt_usages=[usage],
        )
