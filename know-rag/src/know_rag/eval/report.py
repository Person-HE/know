"""评测基线报表（阶段 3）：`eval_data/results/baseline_vector_only.md`。

与 probe 报表的分工：probe 报表是给人工判「相关/不相关」用的（per-hit 表），
这份报表是**指标表**——同一份 gold 上每换一档配置复跑一次，行与行之间就是
阶段 4/5 的对照证据。所以它的形态要服务「对比」：配置快照 + 总指标 + 按题型拆分。

数字纪律：只对本机 gold（gitignore）出数；仓库里 CHANGELOG 只誊数值与条件。
"""

from __future__ import annotations

from typing import Any

from know_rag.eval.runner import CHARS_PER_TOKEN_ESTIMATE, EvalSummary

_MARK = {"通过": "x", "未通过": "!", "未判定": "?"}


def _fmt(v: float, *, pct: bool = False) -> str:
    """nan → 「—」（跳过），百分比一栏小数，其余四位小数。"""
    if v != v:  # nan
        return "—"
    return f"{v:.1%}" if pct else f"{v:.4f}"


def render_eval_markdown(
    summary: EvalSummary,
    *,
    config: dict[str, Any],
    gold_path: str,
    verified_count: int,
    draft_count: int,
    chunk_chars: dict[str, int],
) -> str:
    """chunk_chars：报表层从 know.db 回填的 {chunk_id: 字符数}，算平均输入体量用。"""
    s = summary
    n_answerable = sum(
        1 for r in s.rows if r.entry.expected_answerable and r.error is None
    )
    lines: list[str] = [
        "# 检索基线 · 阶段 3（gold 评测，纯向量）",
        "",
        f"- 生成配置：模型={config.get('embed_model')} 维度={config.get('embed_dim')} "
        f"top_k={s.top_k} 拒答阈值={s.threshold}（**临时口径**：检索侧代理，真标定在阶段 5）",
        f"- gold：{gold_path}（{len(s.rows)} 条，其中人工已核对 {verified_count}、"
        f"待核对草稿 {draft_count}）",
        "- **数字纪律**：verified 草稿上的指标不能对外引用；本表是同一 gold 上"
        "各档配置自比的底稿，对外只誊已核对子集的数字。",
        "",
        f"## 总指标（answerable 子集，n={n_answerable}）",
        "",
        "| 指标 | 值 |",
        "| --- | --- |",
        f"| recall@5 | {_fmt(s.recall5, pct=True)} |",
        f"| recall@10 | {_fmt(s.recall10, pct=True)} |",
        f"| MRR | {_fmt(s.mrr)} |",
        f"| nDCG@10 | {_fmt(s.ndcg10)} |",
        f"| 拒答率（全部题，临时口径） | {_fmt(s.refusal, pct=True)} |",
        f"| 误拒率（answerable 题，临时口径） | {_fmt(s.false_refusal, pct=True)} |",
        f"| 跑批失败 | {s.errors} 题 |",
        "",
        "> 「—」= 无有效样本被跳过（无 gold 不记 0）。拒答率是「top1 分数 < 阈值即拒」的",
        "> 检索代理口径，幻觉率要等生成链路接入后才有——别把这一栏念成误拒率。",
        "",
    ]

    lines += ["## 延迟（ms，最近秩法，与 probe 同口径）", ""]
    if s.latency:
        lines += [
            "| avg | p50 | p95 | max |",
            "| --- | --- | --- | --- |",
            f"| {s.latency['avg']:.1f} | {s.latency['p50']:.1f} "
            f"| {s.latency['p95']:.1f} | {s.latency['max']:.1f} |",
            "",
        ]
    else:
        lines += ["（无成功样本）", ""]

    if chunk_chars:
        chars = [
            sum(chunk_chars.get(cid, 0) for cid in r.retrieved)
            for r in s.rows
            if r.error is None
        ]
        avg_chars = sum(chars) / len(chars) if chars else 0.0
        lines += [
            "## 平均输入体量（top_k 全塞口径）",
            "",
            f"- 平均 {avg_chars:.0f} 字符/题 ≈ "
            f"{avg_chars / CHARS_PER_TOKEN_ESTIMATE:.0f} token（按 1 token ≈ "
            f"{CHARS_PER_TOKEN_ESTIMATE} 字符估，阶段 6 用真实 usage 校准）",
            "",
        ]

    if s.by_qtype:
        lines += [
            "## 按题型拆分（answerable 子集）",
            "",
            "「混合在哪类题上赢」比「平均赢了多少」值钱——这张表是阶段 4 的靶子。",
            "",
            "| 题型 | n | recall@5 | recall@10 | MRR | nDCG@10 |",
            "| --- | --- | --- | --- | --- | --- |",
        ]
        for qt, m in s.by_qtype.items():
            lines.append(
                f"| {qt} | {int(m['n'])} | {_fmt(m['recall@5'], pct=True)} "
                f"| {_fmt(m['recall@10'], pct=True)} | {_fmt(m['mrr'])} "
                f"| {_fmt(m['ndcg@10'])} |"
            )
        lines.append("")

    lines += [
        "## 逐题明细",
        "",
        "每题列 top_k 名次内的命中；`✓` = gold 相关块。这一节供核对 gold 草稿用——",
        "候选标注是不是真回答了问题，逐条看这里。",
        "",
    ]
    for r in s.rows:
        e = r.entry
        tag = "｜不可答" if not e.expected_answerable else ""
        head = f"### {e.qid}（{e.qtype}{tag}）{e.question}"
        if r.error:
            lines += [head, "", f"**ERROR** {r.error}", ""]
            continue
        gold = set(e.relevant_chunk_ids)
        marks = " ".join("✓" if cid in gold else "·" for cid in r.retrieved)
        refuse = "拒" if r.refused else "答"
        lines += [
            head,
            f"- top1={r.top1_score:.4f} [{refuse}] 命中标记：{marks}",
            f"- note：{e.note}｜标注状态：{'已核对' if e.verified else '草稿'}",
            "",
        ]
    return "\n".join(lines) + "\n"
