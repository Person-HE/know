"""摄取报表：阶段 1 的交付物就是这份文档，而不是「跑成功了」。

为什么单独一个模块：报表的读者是他自己（以及以后看简历的人），
而 pipeline 的读者是机器。两者的取舍不一样——pipeline 关心对不对，
报表关心「少掉的那些为什么少」。

报表里三条刻意的设计：
1. 分域出数字，不混算。混算会让个人认知库的效果被工程规范文档稀释，
   而简历上真正想说的是前者。
2. 失败必须逐条列原因。「成功 N 篇」一句带过是这个阶段最常见的错法，
   而 N 里少掉的那些恰好最需要被检索（扫描件、编码怪的、空文件）。
3. 每个容易被误读的数都附口径说明（门槛用字节还是字符、平均块长含不含重叠）。
"""

from __future__ import annotations

import statistics
from collections import Counter
from typing import Any

from know_rag.ingest.pipeline import DocOutcome, IngestSummary
from know_rag.ingest.readers import NOTE_CRLF


def tier_stats(summary: IngestSummary) -> dict[str, dict[str, Any]]:
    """按 tier 分组：每个域各出一组数字。"""
    out: dict[str, dict[str, Any]] = {}
    for o in summary.outcomes:
        t = out.setdefault(
            o.tier,
            {"docs": 0, "failed": 0, "chunks": 0, "chars": [], "notes": 0, "crlf": 0},
        )
        t["docs"] += 1
        t["chunks"] += o.chunks
        if o.status == "failed":
            t["failed"] += 1
        else:
            t["chars"].append(o.chars)
            # 「换行归一化」是常态不是异常，分开计；报表那一列要留给人看得见的异常
            anomalies = [n for n in o.notes if n != NOTE_CRLF]
            t["notes"] += len(anomalies)
            t["crlf"] += int(NOTE_CRLF in o.notes)
    for _tier, t in out.items():
        chars = t["chars"] or [0]
        t["median_chars"] = int(statistics.median(chars))
        t["total_chars"] = sum(t["chars"])
        t["avg_chunk_chars"] = int(t["total_chars"] / max(1, t["chunks"]))
    return out


def _failure_block(summary: IngestSummary) -> list[str]:
    lines = ["## 失败清单（逐条原因，不许一句话过）", ""]
    if not summary.failed:
        lines.append("（本次无失败）")
    by_code: dict[str, list[DocOutcome]] = {}
    for o in summary.failed:
        by_code.setdefault(o.error_code or "?", []).append(o)
    for code, items in sorted(by_code.items(), key=lambda kv: -len(kv[1])):
        lines.append(f"### {code}（{len(items)} 篇）")
        lines.append(f"- 首条原文原因：{items[0].error_message}")
        for o in items[:40]:
            lines.append(f"- {o.tier} · {o.rel_path}")
        if len(items) > 40:
            lines.append(f"- …另有 {len(items) - 40} 篇同因")
        lines.append("")
    return lines


def _note_block(summary: IngestSummary, crlf_docs: int) -> list[str]:
    noted = [
        (o, [n for n in o.notes if n != NOTE_CRLF])
        for o in summary.ok
        if any(n != NOTE_CRLF for n in o.notes)
    ]
    lines = [
        "## 异常备注（编码回退 / 版式嫌疑 / 空白页）",
        "",
        f"- 换行归一化（CRLF）：{crlf_docs} 篇——Windows 文本文件的常态，不算异常，"
        "只在分域表里单列一栏，不占下面的清单。",
        f"- 真异常：{len(noted)} 篇。",
        "",
    ]
    if not noted:
        lines.append("（无）")
    for o, anomalies in noted[:40]:
        lines.append(f"- {o.tier} · {o.rel_path}：{'；'.join(anomalies)}")
    if len(noted) > 40:
        lines.append(f"- …另有 {len(noted) - 40} 篇")
    return lines


def render_report(summary: IngestSummary, gates: dict[str, tuple[bool, str]]) -> str:
    stats = tier_stats(summary)
    total_chunks = sum(int(s["chunks"]) for s in stats.values())
    db = summary.db_counts
    crlf_docs = sum(int(s["crlf"]) for s in stats.values())
    cp = summary.chunk_params
    exts = Counter(o.rel_path.rsplit(".", 1)[-1].lower() for o in summary.ok)
    coverage_gap: list[str] = []
    if not (exts.get("pdf") or exts.get("docx")):
        coverage_gap.append(
            "- 覆盖缺口：本批没有 pdf/docx 真实样本，"
            "`_read_pdf`/`_read_docx` 两条路径只有合成测试覆盖，真材实料的验证还没发生。"
        )

    lines: list[str] = [
        "# 摄取报表（阶段 1）",
        "",
        f"- 开始：{summary.started_at} 结束：{summary.finished_at}",
        f"- 来源：{', '.join(summary.roots)}",
        f"- 入库文件扩展名：{dict(exts.most_common())}",
        *coverage_gap,
        f"- 分块参数：max_chars={cp.get('max_chars')} "
        f"overlap_chars={cp.get('overlap_chars')} "
        f"重叠钳制上限={cp.get('overlap_max_ratio')}×max（改数在 config.py）",
        f"- 扫到候选：{summary.scanned} 篇；"
        f"低于门槛（<{summary.min_bytes} 字节）跳过 {summary.skipped_small} 篇",
        f"- 成功 {len(summary.ok)} 篇 / 失败 {len(summary.failed)} 篇 / "
        f"共 {total_chunks} 块",
        f"- 库里实际：documents={db.get('documents')} indexed={db.get('indexed')} "
        f"failed={db.get('failed')} chunks={db.get('chunks')} "
        f"孤儿块={db.get('orphan_chunks')}",
        "- 门槛单位是字节，`corpus_inventory.md` 那份清点用字符（≥2000 字）："
        "中文 1 字 ≈3 字节，字节门槛更松，所以这里的篇数会比那份多，不是口径冲突。",
        "",
        "## 分域数字",
        "",
        "「平均块长」= 该域总字数 ÷ 块数，不含相邻块重复的那段；"
        "直接 `SELECT length(text)` 量出来的块长会比它大（大出来的就是重叠），"
        "两个数别混着引用。",
        "",
        "| tier | 篇数 | 失败 | 块数 | 中位字数 | 平均块长(字) | 真异常备注 | 换行归一化 |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for tier, t in sorted(stats.items(), key=lambda kv: -kv[1]["chunks"]):
        lines.append(
            f"| {tier} | {t['docs']} | {t['failed']} | {t['chunks']} | "
            f"{t['median_chars']} | {t['avg_chunk_chars']} | {t['notes']} | {t['crlf']} |"
        )

    lines += [
        "",
        "## 图片（本阶段不接 OCR，但要有结论而不是假装没看见）",
        "",
        f"- 扫到图片文件：{summary.images_seen} 张（含各尺寸）",
        f"- 被 md/txt 引用的：{summary.images_referenced} 张"
        "——只有这部分进候选，以 AIB002 记为「待 OCR」",
        "- 判据：没被任何文档引用的图片是渲染/测试产物（截图、视频帧、e2e 画面），"
        "收进库只会让检索结果混进截图；全量记成失败又会把真正的解析失败埋掉。"
        "本机的实测比例见 `../docs/py-refactor/01_环境实测与约束.md`。",
        "- 限制：只解析 md/txt 的图链；pdf/docx 的内嵌图不在这里判，"
        "需要 OCR 时要单独补一道。",
        "",
    ]
    lines += _failure_block(summary)
    lines += [""]
    lines += _note_block(summary, crlf_docs)

    lines += ["", "## gate 自检", ""]
    for name, (passed, detail) in gates.items():
        lines.append(f"- [{'x' if passed else ' '}] {name}：{detail}")
    lines.append("")
    return "\n".join(lines)


__all__ = ["render_report", "tier_stats"]
