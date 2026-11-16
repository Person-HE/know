"""基线自证：`know-rag probe` 的后端。

为什么这个阶段需要一个「向自己证明」的工具，而不是跑几条 query 看着像样就过：
阶段 2 的基线不拿另一个语言栈的实现当参照物，它靠两条立住——
    (a) 确定性：同一条 query 连跑两次，top-k 的 chunk_id 与顺序必须逐条一致。
        不一致就说明分数口径或索引顺序不可复现，后面一切「提升了多少」都作废。
    (b) 人工判定：相关与否由人眼逐条定，不由「另一个实现也这么返回」定。
        填不满这一列，gate 3 就是未判定，未判定不算通过。

报表里那个 `人工判定` 列是本工具唯一的「人」的部分，也是阶段 3 gold 标注的前身。
重跑 probe 会**保留**你已经填进去的判定（按 query 原文 + 名次匹配），
否则一次工具运行就抹掉一次人工劳动，那种工具没人愿意第二次跑。
"""

from __future__ import annotations

import math
import re
import time
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from know_rag.domain.ports import Embedder, VectorStore
from know_rag.domain.types import Hit

# 判定列只认这两个词，别的写法（"挺相关"、"大概"）一律当未填。
# 收紧词表的代价是多打两个字，收益是「相关率」这个数可复算、可写进报表。
JUDGEMENT_RELEVANT = "相关"
JUDGEMENT_IRRELEVANT = "不相关"
_JUDGEMENTS = {JUDGEMENT_RELEVANT, JUDGEMENT_IRRELEVANT}

# 报表里的命中行形状（9 列，判定在第 8 个单元格里）：
# | 名次 | chunk_id | 层级 | 相对路径 | 分数 | 块字数 | 片段 | 人工判定 | 不相关的为什么 |
_ROW_RE = re.compile(r"^\|\s*(\d+)\s*\|")
_JUDGEMENT_CELL = 7
_MIN_CELLS = 9


@dataclass
class ProbeHitRow:
    rank: int
    chunk_id: str
    doc_id: str
    score: float
    chars: int
    tier: str
    rel_path: str
    snippet: str
    judgement: str = ""


@dataclass
class ProbeResult:
    query: str
    rows: list[ProbeHitRow] = field(default_factory=list)
    second_ids: list[str] = field(default_factory=list)
    embed_ms: float = 0.0
    search_ms: float = 0.0
    total_ms: float = 0.0
    error: str | None = None

    @property
    def deterministic(self) -> bool:
        return self.error is None and [r.chunk_id for r in self.rows] == self.second_ids


@dataclass
class Gate:
    name: str
    status: str  # 通过 / 未通过 / 未判定
    detail: str

    @property
    def passed(self) -> bool:
        return self.status == "通过"

    @property
    def undecided(self) -> bool:
        return self.status == "未判定"


DocLabel = tuple[str, str]  # (tier, rel_path)
LabelFn = Callable[[str], DocLabel]


async def run_probe(
    queries: Sequence[str],
    kb_id: int,
    *,
    store: VectorStore,
    embedder: Embedder,
    top_k: int,
    labels: LabelFn,
) -> list[ProbeResult]:
    """每条 query 跑两遍：第一遍出报表，第二遍只验证顺序一致（gate 2）。

    两遍都要真跑：只跑一遍然后把「上次结果」当对照，那是对缓存 consistency 的自证，
    不是对检索的自证。
    """
    out: list[ProbeResult] = []
    for q in queries:
        res = ProbeResult(query=q)
        t0 = time.perf_counter()
        try:
            qv = await embedder.embed([q])
            embed_ms = (time.perf_counter() - t0) * 1000
            t1 = time.perf_counter()
            hits = store.knn(qv[0], kb_id, top_k)
            res.search_ms = round((time.perf_counter() - t1) * 1000, 1)
            res.embed_ms = round(embed_ms, 1)
            res.total_ms = round(res.embed_ms + res.search_ms, 1)
            res.rows = _to_rows(hits, labels)
            res.second_ids = [h.chunk_id for h in store.knn(qv[0], kb_id, top_k)]
        except Exception as exc:
            # probe 是诊断工具：一条 query 炸（空库、维度漂移、服务掉线）不该终止整轮，
            # 剩下的 query 还要跑完才能给出「多少条一致 / 多少条错」的可判定报表。
            res.error = f"{type(exc).__name__}: {exc}"
        out.append(res)
    return out


def _to_rows(hits: Iterable[Hit], labels: LabelFn) -> list[ProbeHitRow]:
    rows: list[ProbeHitRow] = []
    for i, h in enumerate(hits, start=1):
        tier, rel = labels(h.doc_id)
        rows.append(
            ProbeHitRow(
                rank=i,
                chunk_id=h.chunk_id,
                doc_id=h.doc_id,
                score=round(h.score, 4),
                chars=len(h.text),
                tier=tier,
                rel_path=rel,
                snippet=_snippet(h.text),
            )
        )
    return rows


def _esc(text: str) -> str:
    """把正文片段里的竖线换成 U+2223，防止片段撑破 Markdown 表格结构。

    这不是装饰：语料是技术笔记，代码块里的 `a | b` 和 shell 管道满地都是，
    一条没转义的片段会让整行错列，然后判定就填到错的格子里去了。
    """
    return text.replace("|", "∣").replace("\n", " ").replace("\r", " ")


def _snippet(text: str, limit: int = 90) -> str:
    """取块首 90 字。报表是给人判相关性的，块头一般带小标题，比只给 chunk_id 有用得多。"""
    flat = " ".join(text.split())
    return _esc(flat[:limit] + ("…" if len(flat) > limit else ""))


def percentiles(values: Sequence[float]) -> dict[str, float]:
    """avg / p50 / p95 / max，用最近秩法（p 分位取排序后第 ceil(p·n) 个）。

    为什么自己实现而不是 numpy.percentile 的默认线性插值：
    插值会报出「p95 = 12.7ms」这种任何一次真实请求都没产生过的数，
    而面试里「你这个 p95 是哪一次请求」要答得上来。最近秩给的一定是真实样本值。
    """
    if not values:
        return {"avg": 0.0, "p50": 0.0, "p95": 0.0, "max": 0.0}
    ordered = sorted(values)
    n = len(ordered)

    def rank(p: float) -> float:
        idx = max(1, math.ceil(p * n))
        return ordered[min(idx, n) - 1]

    return {
        "avg": round(sum(ordered) / n, 1),
        "p50": round(rank(0.50), 1),
        "p95": round(rank(0.95), 1),
        "max": round(ordered[-1], 1),
    }


def relevant_rate(results: Sequence[ProbeResult]) -> tuple[int, int, float]:
    """已判定条数、判为相关的条数、相关率。

    分母是**已判定**的命中数，不是全部命中——这条口径必须写清，
    否则「填了 5 条全相关」会被读成「20×5 里 100% 相关」。
    gate3 的「≥60%」另有一道前置：没填满全部行就不给判定（见 build_gates）。
    """
    judged = 0
    good = 0
    for r in results:
        for h in r.rows:
            if h.judgement == JUDGEMENT_RELEVANT:
                judged += 1
                good += 1
            elif h.judgement == JUDGEMENT_IRRELEVANT:
                judged += 1
    rate = good / judged if judged else 0.0
    return judged, good, rate


def build_gates(
    results: Sequence[ProbeResult],
    *,
    top_k: int,
    normalize_gate: tuple[bool, str],
    dim_expected: int,
    dim_declared: int | None,
    vector_count: int,
) -> list[Gate]:
    """五条 gate（执行手册 03 阶段 2）。任何一条判不了就给「未判定」，绝不给「通过」。"""
    gates: list[Gate] = []

    ok, detail = normalize_gate
    gates.append(
        Gate(
            "gate1 normalize 单测",
            "通过" if ok else "未通过",
            detail,
        )
    )

    n = len(results)
    det = [r for r in results if r.deterministic]
    bad = [r.query for r in results if not r.deterministic]
    gates.append(
        Gate(
            "gate2 确定性（同 query 连跑两次 top-k 逐条一致）",
            "通过" if n and len(det) == n else ("未判定" if not n else "未通过"),
            f"{len(det)}/{n} 条一致"
            + (f"；不一致的：{bad[:3]}" if bad else ""),
        )
    )

    judged, good, rate = relevant_rate(results)
    total_hits = sum(len(r.rows) for r in results)
    if judged == 0:
        gates.append(
            Gate(
                "gate3 人工相关率 ≥60%",
                "未判定",
                f"人工判定列一条都没填（共 {total_hits} 行待填）。"
                "填完 retrieval_baseline.md 的「人工判定」列再重跑本命令。",
            )
        )
    elif judged < total_hits:
        gates.append(
            Gate(
                "gate3 人工相关率 ≥60%",
                "未判定",
                f"只填了 {judged}/{total_hits} 行；未填满不给判定，部分填写的相关率不能当结论。",
            )
        )
    else:
        gates.append(
            Gate(
                "gate3 人工相关率 ≥60%",
                "通过" if rate >= 0.6 else "未通过",
                f"{good}/{judged} = {rate * 100:.1f}%",
            )
        )

    lat = percentiles([r.total_ms for r in results if r.error is None])
    gates.append(
        Gate(
            "gate4 延迟实测已落表",
            "通过" if results else "未判定",
            f"avg={lat['avg']}ms p50={lat['p50']}ms p95={lat['p95']}ms max={lat['max']}ms"
            f"（{len([r for r in results if r.error is None])} 条有效）",
        )
    )

    dim_ok = dim_declared is not None and dim_declared == dim_expected
    gates.append(
        Gate(
            "gate5 维度自检",
            "通过" if dim_ok else "未通过",
            f"表声明={dim_declared} 配置/实测={dim_expected} 库内向量={vector_count} 条",
        )
    )
    return gates


def merge_judgements(
    results: list[ProbeResult], previous: dict[tuple[str, int], str]
) -> None:
    """把上一版报表里的人工判定接回来（原地修改 rows.judgement）。

    匹配键是 (query 原文, 名次)。不按 chunk_id 匹配是有意的：
    重嵌入后同一块的 id 不变，但一次 ingest 重切块会让 id 全变，
    那时按 id 匹配会把所有判定清空，按 (query, 名次) 至少还留得住「这个问题第 3 名我判过」。
    代价是名次漂移会串位——所以报表里同时打印 chunk_id，填判定的人能看到串了没有。
    """
    for r in results:
        for row in r.rows:
            prev = previous.get((r.query, row.rank))
            if prev in _JUDGEMENTS:
                row.judgement = prev


_QUERY_HEAD_RE = re.compile(r"^### Q\d+: (.*)$")


def parse_judgements(markdown: str) -> dict[tuple[str, int], str]:
    """从旧报表里读回判定列，返回 {(query 原文, 名次): 判定}。

    解析与渲染都在本模块，列数改了一边另一边当场红（见 test_baseline.py 的往返测试）。

    两个坑是实测踩出来的：
    1. query 标题不能用 `split(": ")` 取正文——「六爻模型: 准确率怎么算」这种带冒号的问题
       会被从中间截断，截断后的串回匹配不上任何 query，判定的持久化就悄悄失效。
    2. 命中片段里的竖线已由 `_esc()` 换掉，所以按 `|` 切出来的单元格数才可信。
    """
    out: dict[tuple[str, int], str] = {}
    current: str | None = None
    for line in markdown.splitlines():
        head = _QUERY_HEAD_RE.match(line)
        if head:
            current = head.group(1).strip()
            continue
        if current is None or not _ROW_RE.match(line.strip()):
            continue
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) < _MIN_CELLS:
            continue
        try:
            rank = int(cells[0])
        except ValueError:
            continue
        judgement = cells[_JUDGEMENT_CELL]
        if judgement in _JUDGEMENTS:
            out[(current, rank)] = judgement
    return out


def render_markdown(
    results: Sequence[ProbeResult],
    gates: Sequence[Gate],
    *,
    config: dict[str, Any],
    top_k: int,
    queries_path: str,
    now: datetime | None = None,
) -> str:
    ts = now or datetime.now(UTC)
    lat = percentiles([r.total_ms for r in results if r.error is None])
    embed_lat = percentiles([r.embed_ms for r in results if r.error is None])
    search_lat = percentiles([r.search_ms for r in results if r.error is None])
    judged, good, rate = relevant_rate(results)
    total_hits = sum(len(r.rows) for r in results)

    judgement_line = (
        f"共 {total_hits} 行（{len(results)} 条 query × top_k={top_k}）。"
        "判定列只填「相关」或「不相关」，不相关的必须在最后一列写一句为什么——"
        "那些理由是阶段 4 加 BM25 的靶子（型号、专名、错误码、代码片段这几类召回不动，"
        f"就是词法匹配的活）。目前已填 {judged}/{total_hits}，其中相关 {good}"
        f"（{rate * 100:.1f}%，分母是已判定行）。"
    )

    lines: list[str] = [
        "# 检索基线 · 阶段 2（纯向量召回，无融合无精排）",
        "",
        f"- 生成时间：{ts.strftime('%Y-%m-%d %H:%M:%S')} UTC",
        f"- 配置快照：模型={config.get('embed_model')} 维度={config.get('embed_dim')} "
        f"top_k={top_k} 库内向量={config.get('vector_count')} 条 "
        f"文本库={config.get('chunk_count')} 块 / {config.get('doc_count')} 篇",
        f"- query 来源：{queries_path}（{len(results)} 条）",
        "- 分数口径：`score = 1 - d²/2`，d 为 sqlite-vec 的 L2 距离，存的是 L2 归一化后的向量。"
        "这一条是全套阈值能成立的前提，见 `embedding/normalize.py`。",
        "- 口径修订记录：阶段 2 gate1 原写 `cosine_from_l2(√2)==0.5`，2026-10-16 第一次真跑测试判红后"
        "纠正为 `d=1 → 0.5`、`d=√2 → 0.0`。公式 `1-d²/2` 没变，错的是文档把锚点挂到了别的距离上。",
        "",
        "## gate 汇总",
        "",
    ]
    for g in gates:
        mark = {"通过": "x", "未通过": "!", "未判定": "?"}[g.status]
        lines.append(f"- [{mark}] {g.status}｜{g.name}：{g.detail}")
    lines += [
        "",
        "## 延迟（单位 ms，最近秩法，见 `retrieval/baseline.py::percentiles`）",
        "",
        "| 指标 | avg | p50 | p95 | max |",
        "| --- | --- | --- | --- | --- |",
        f"| 端到端（嵌入+KNN） | {lat['avg']} | {lat['p50']} | {lat['p95']} | {lat['max']} |",
        f"| 查询嵌入 | {embed_lat['avg']} | {embed_lat['p50']} | {embed_lat['p95']} |"
        f" {embed_lat['max']} |",
        f"| KNN 检索 | {search_lat['avg']} | {search_lat['p50']} | {search_lat['p95']} |"
        f" {search_lat['max']} |",
        "",
        "## 人工判定的填法",
        "",
        judgement_line,
        "",
        "> 重跑 `know-rag probe` 会按 (query, 名次) 保留你填的判定；但名次会变，"
        "填之前先看 chunk_id 对不对得上上一版。",
        "",
        "---",
        "",
    ]
    for i, r in enumerate(results, start=1):
        head = f"### Q{i}: {r.query}"
        if r.error:
            lines += [head, "", f"**ERROR** {r.error}", ""]
            continue
        flag = "确定性一致" if r.deterministic else "确定性不一致（gate2 抓到了）"
        lines += [
            head,
            "",
            f"- embed={r.embed_ms}ms knn={r.search_ms}ms 合计={r.total_ms}ms｜二次跑：{flag}",
            "",
            "| 名次 | chunk_id | 层级 | 相对路径 | 分数 | 块字数 | 片段 | 人工判定 | 不相关的为什么 |",
            "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        ]
        for row in r.rows:
            lines.append(
                f"| {row.rank} | `{row.chunk_id}` | {row.tier} | {row.rel_path} | "
                f"{row.score:.4f} | {row.chars} | {row.snippet} | {row.judgement} | |"
            )
        lines.append("")
    return "\n".join(lines) + "\n"
