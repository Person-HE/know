"""语料计划：声明「哪些目录属于哪个域」，以及摄取时的三道门槛。

计划文件默认在 `data/corpus_plan.json`（gitignore 内，机器本地），仓库只提交
`eval_data/corpus_plan.example.json` 的形态。理由：里面全是他机器上的真实路径
（个人知识库在 %APPDATA% 下），提交进仓库等于把私人目录结构发布出去。

plan 单独一个模块的原因是它会被 CLI、报表、测试三方用到；
把它放在 pipeline 里会让「读计划」这件事看起来像摄取的一部分。
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

from know_rag.errors import ErrorCode, ParamError


@dataclass(frozen=True)
class CorpusRoot:
    """一个语料来源。tier 是「这批文档属于哪个域」，报表按它分组出指标。"""

    tier: str
    label: str
    path: Path


def load_plan(path: Path) -> tuple[int, int, bool, list[CorpusRoot]]:
    """返回 (kb_id, min_bytes, prune, roots)。

    label 唯一性是这里校验的，不是靠「目录名刚好不一样」：
    Know/docs 与 OpenAPP/Service/docs 的目录名都是 `docs`，
    第一版就是拿目录名当前缀，459 个候选撞出 10 个相同 rel_path，
    9 篇文档被静默覆盖（报表 327、库里 318）。
    """
    raw = json.loads(path.read_text(encoding="utf-8"))
    roots = [
        CorpusRoot(tier=str(r["tier"]), label=str(r.get("label", "")), path=Path(r["path"]))
        for r in raw["roots"]
    ]
    keys = [(r.tier, r.label) for r in roots]
    dup = sorted({k for k in keys if keys.count(k) > 1})
    if dup:
        raise ParamError(
            ErrorCode.AIP003,
            f"语料计划里 (tier, label) 组合重复：{dup}；label 必须唯一，"
            "否则不同目录的同名文件会在 rel_path 上互相覆盖",
            {"duplicated": ["/".join(d) for d in dup]},
        )
    kb_id = int(raw.get("kb_id", 1))
    min_bytes = int(raw.get("min_bytes", 2000))
    prune = bool(raw.get("prune", True))
    return kb_id, min_bytes, prune, roots


__all__ = ["CorpusRoot", "load_plan"]
