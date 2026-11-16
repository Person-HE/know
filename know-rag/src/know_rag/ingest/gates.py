"""阶段 1 的 gate：把「手工核对报表」变成机器判定，并且允许说「未判定」。

三条刻意的设计：
1. 判不了就说判不了。首次运行没法证幂等（拿一次的数字和自己比是假绿），
   所以 gate2 报 `False` + 原因，而不是跳过。
2. 对账类 gate 优先于「数量看起来正常」。gate1b（报表数 == 库里 indexed）
   是实测逼出来的：曾经报表 327、库里 318，9 篇被 rel_path 覆盖，
   任何「只看报表」的检查都发现不了。
3. gate 不写死 True。gate1 原本写成 `True`（理由是「失败一定会带 code」），
   那是给「悄悄漏文档」发合格证，现在真数一遍有没有带原因。
4. 语料是活的，所以 gate2 的命题是「同一输入两次输出一致」，不是「两次总数一样」。
   他的目录天天在编辑，聚合数一定会漂；把漂移判成幂等失败，等于每次都响一次假警报，
   而假警报的训练结果是真事故也被当成噪声。逐篇指纹（内容哈希 + 块数）才能把两者分开。
"""

from __future__ import annotations

from typing import Any

from know_rag.ingest.pipeline import IngestSummary
from know_rag.ingest.scan import IMAGE_EXTS

GATE2 = "gate2 同输入同输出（幂等）"


def doc_signature(summary: IngestSummary) -> dict[str, str]:
    """每篇文档的指纹：内容哈希前 12 位 + 块数。

    gate2 要靠它区分两种「数字变了」：语料本身被改了（他的目录是活的，天天在改），
    和同一篇内容两次切出不同块数（幂等坏了，是真事故）。
    只比聚合总数分不出这两者——第一版就是被一次正常的文档编辑判成「幂等失败」。
    """
    return {o.rel_path: f"{o.sha[:12]}:{o.chunks}" for o in summary.ok}


def evaluate_gates(
    summary: IngestSummary,
    prev_counts: dict[str, Any] | None,
    chunker_gate: tuple[bool, str],
) -> dict[str, tuple[bool, str]]:
    db = summary.db_counts
    gates: dict[str, tuple[bool, str]] = {}

    codes: dict[str, int] = {}
    for o in summary.failed:
        codes[o.error_code or "?"] = codes.get(o.error_code or "?", 0) + 1
    reasonless = [o for o in summary.failed if not o.error_code or not o.error_message]
    gates["gate1 失败逐条有原因"] = (
        not reasonless,
        f"失败 {len(summary.failed)} 篇，按错误码分组 {codes or '无'}，"
        f"其中没有原因的 {len(reasonless)} 篇"
        + (
            "（明细见失败清单）"
            if not reasonless
            else "：" + "、".join(o.rel_path for o in reasonless[:5])
        ),
    )

    gates["gate1b 报表数与库里一致"] = (
        len(summary.ok) == db.get("indexed"),
        f"本次成功 {len(summary.ok)} 篇，库里 status=indexed {db.get('indexed')} 行"
        f"（prune={summary.pruned} 行被清理）",
    )

    gates[GATE2] = _gate2(summary, prev_counts, db)

    gates["gate3 无孤儿块"] = (
        db.get("orphan_chunks", -1) == 0,
        f"孤儿块 {db.get('orphan_chunks')} 条（外键 ON DELETE CASCADE + prune 的结果）",
    )

    # 图片的引用判据要有对账：失败清单里的图片条数必须等于「被引用的图片数」。
    # 不等说明扫描口径和引用解析漂移了（比如改了后缀集合忘了改引用判据）。
    image_failures = [
        o for o in summary.failed if o.rel_path.rsplit(".", 1)[-1].lower() in IMAGE_EXTS
    ]
    gates["gate3b 图片按引用进失败清单"] = (
        len(image_failures) == summary.images_referenced,
        f"被引用图片 {summary.images_referenced} 张，失败清单里的图片 {len(image_failures)} 条"
        f"（扫到图片总数 {summary.images_seen} 张，未引用的不进候选）",
    )

    gates["gate4 chunker 四条测试"] = chunker_gate
    return gates


def _gate2(
    summary: IngestSummary, prev_counts: dict[str, Any] | None, db: dict[str, int]
) -> tuple[bool, str]:
    """幂等判定只在「输入没变的那批文档」上做，语料本身的增删改不参与。

    三种输出：未判定（首次或旧格式快照）、不通过（同一份内容两次块数不同）、
    通过（逐篇指纹一致，附带说明语料变动了几篇）。
    """
    if prev_counts is None:
        return False, "首次运行，未判定——再跑一次 ingest 才算"
    prev_raw = prev_counts.get("per_doc")
    cur = doc_signature(summary)
    if not isinstance(prev_raw, dict):
        # 旧快照只有聚合数，比不出逐篇；不判失败，只说这次判不了。
        return (
            False,
            "上次快照是旧格式（只有 documents/chunks 总数，没有逐篇指纹），未判定；"
            "再跑一次 ingest 就能逐篇比",
        )
    prev = {str(k): str(v) for k, v in prev_raw.items()}
    added = sorted(set(cur) - set(prev))
    removed = sorted(set(prev) - set(cur))
    common = set(prev) & set(cur)
    moved = sorted(k for k in common if prev[k] != cur[k])
    # 内容哈希一样、块数却不一样：切块逻辑不确定的证据，这才是幂等真的坏了。
    hard = [k for k in moved if prev[k].split(":")[0] == cur[k].split(":")[0]]
    if hard:
        return (
            False,
            f"同一篇内容两次切出不同块数，幂等坏了：{len(hard)} 篇，"
            f"例如 {hard[:3]}（{prev[hard[0]]} → {cur[hard[0]]}）",
        )
    still = len(common) - len(moved)
    drift = f"新增 {len(added)}、删除 {len(removed)}、内容改动 {len(moved)}"
    if not added and not removed and not moved:
        return (
            True,
            f"逐篇指纹一致：{still} 篇，库里 {db.get('documents')} 文档 / {db.get('chunks')} 块",
        )
    sample = [x for x in (moved + added + removed)[:3]]
    return (
        True,
        f"未变动的 {still} 篇两次块数一致（幂等成立）；语料本身有变动（{drift}），"
        f"不参与判定，例如 {sample}",
    )


__all__ = ["GATE2", "doc_signature", "evaluate_gates"]
