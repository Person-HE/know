"""gold 数据集的加载与校验（阶段 3）。

gold.jsonl 的 schema 在 03 手册阶段 3 就定死了，字段多一个少一个都算坏行：
{"qid","question","kb_id","relevant_chunk_ids","relevance","expected_answerable",
 "qtype","note","verified"}

隐私线：真实 gold 含他语料的话题与 chunk_id，**不入库**（gitignore），仓库只留
`gold.example.jsonl` 形态。可复现性靠 schema 校验 + 每条必填 note（出题依据）。

校验的立场：坏行宁可整条拒绝也不静默修——评测集里一条被工具「好心」改过的标注，
污染的是所有阶段的对照数字，而且你不会知道。
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

from know_rag.errors import ErrorCode, KnowError

# qtype 四档：术语型/语义型/口语型给阶段 4 拆「混合在哪类题上赢」；不可答给误拒率。
QTYPES = ("术语型", "语义型", "口语型", "不可答")


class GoldFormatError(KnowError):
    """gold 文件坏行/坏结构。抛出而非跳过：见模块 docstring 的立场。"""


@dataclass
class GoldEntry:
    qid: str
    question: str
    kb_id: int
    relevant_chunk_ids: list[str]
    relevance: dict[str, int] = field(default_factory=dict)
    expected_answerable: bool = True
    qtype: str = "语义型"
    note: str = ""
    verified: bool = False

    @property
    def relevance_map(self) -> dict[str, int]:
        """nDCG 的输入。relevance 缺省时全部按 2 档（直接回答）处理。"""
        if self.relevance:
            return self.relevance
        return {cid: 2 for cid in self.relevant_chunk_ids}


def load_gold(path: Path) -> list[GoldEntry]:
    """读 gold.jsonl 并做结构 + 语义双重校验。任何一条不合法 → GoldFormatError。"""
    if not path.exists():
        raise GoldFormatError(
            ErrorCode.AIP003,
            f"gold 文件不存在：{path}",
            {"path": str(path), "hint": "见 eval_data/gold.example.jsonl 的字段形态"},
        )
    entries: list[GoldEntry] = []
    seen_qids: set[str] = set()
    for lineno, raw in enumerate(
        path.read_text(encoding="utf-8").splitlines(), start=1
    ):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError as exc:
            raise GoldFormatError(
                ErrorCode.AIP003, f"gold 第 {lineno} 行不是合法 JSON：{exc.msg}"
            ) from exc
        entries.append(_validate_entry(obj, lineno))
        if entries[-1].qid in seen_qids:
            raise GoldFormatError(
                ErrorCode.AIP003, f"gold 第 {lineno} 行 qid 重复：{entries[-1].qid}"
            )
        seen_qids.add(entries[-1].qid)
    if not entries:
        raise GoldFormatError(ErrorCode.AIP003, "gold 文件一条有效记录都没有")
    return entries


def _validate_entry(obj: dict[str, object], lineno: int) -> GoldEntry:
    def req(key: str) -> object:
        v = obj.get(key)
        if v is None or v == "":
            raise GoldFormatError(
                ErrorCode.AIP003, f"gold 第 {lineno} 行缺必填字段 {key}"
            )
        return v

    qid = str(req("qid"))
    question = str(req("question")).strip()
    if not question:
        raise GoldFormatError(ErrorCode.AIP003, f"gold 第 {lineno} 行 question 是空白")
    kb_raw = req("kb_id")
    if not isinstance(kb_raw, (int, str)):
        raise GoldFormatError(
            ErrorCode.AIP003, f"gold 第 {lineno} 行 kb_id 不是整数"
        )
    kb_id = int(kb_raw)

    rel_raw = obj.get("relevant_chunk_ids", [])
    if not isinstance(rel_raw, list):
        raise GoldFormatError(
            ErrorCode.AIP003, f"gold 第 {lineno} 行 relevant_chunk_ids 不是数组"
        )
    relevant = [str(c) for c in rel_raw]

    rel_map_raw = obj.get("relevance", {})
    if not isinstance(rel_map_raw, dict):
        raise GoldFormatError(
            ErrorCode.AIP003, f"gold 第 {lineno} 行 relevance 不是对象"
        )
    relevance = {str(k): int(v) for k, v in rel_map_raw.items()}

    answerable = bool(obj.get("expected_answerable", True))
    qtype = str(obj.get("qtype", "语义型"))
    if qtype not in QTYPES:
        raise GoldFormatError(
            ErrorCode.AIP003,
            f"gold 第 {lineno} 行 qtype={qtype!r} 不在 {QTYPES} 里",
        )
    note = str(obj.get("note", "")).strip()
    if not note:
        raise GoldFormatError(
            ErrorCode.AIP003, f"gold 第 {lineno} 行缺 note（出题依据必填——没有依据的题不算标注）"
        )

    # 语义校验：该答的题必须有 gold；relevance 的键必须 ⊆ relevant_chunk_ids；
    # 不可答题**不允许**有 gold（有 gold 就不是不可答，是标注自相矛盾）。
    if answerable and not relevant:
        raise GoldFormatError(
            ErrorCode.AIP003, f"gold 第 {lineno} 行（{qid}）expected_answerable 但没有相关块"
        )
    if not answerable and relevant:
        raise GoldFormatError(
            ErrorCode.AIP003,
            f"gold 第 {lineno} 行（{qid}）不可答题却给了相关块 {relevant[:2]}…",
        )
    extra = set(relevance) - set(relevant)
    if extra:
        raise GoldFormatError(
            ErrorCode.AIP003,
            f"gold 第 {lineno} 行（{qid}）relevance 的键超出 relevant_chunk_ids："
            f"{sorted(extra)[:3]}",
        )
    bad_grades = {g for g in relevance.values() if g not in (1, 2)}
    if bad_grades:
        raise GoldFormatError(
            ErrorCode.AIP003,
            f"gold 第 {lineno} 行（{qid}）relevance 只允许 1/2 两档，出现 {sorted(bad_grades)}",
        )

    return GoldEntry(
        qid=qid,
        question=question,
        kb_id=kb_id,
        relevant_chunk_ids=relevant,
        relevance=relevance,
        expected_answerable=answerable,
        qtype=qtype,
        note=note,
        verified=bool(obj.get("verified", False)),
    )
