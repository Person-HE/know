"""图谱关系受控词表。

一比一对应归档设计 ``src/server/graph/models/graphEnums.ts``：
8 值受控枚举、中文展示映射、默认方向性、LLM 输出别名归一化表、边来源枚举。

``related`` 是词表内唯一的兜底值：LLM 吐出词表外的关系词时落到它，
保证 ``relation_type`` 永远合法，绝不把模型自由发挥的字符串写进数据库。
"""
from __future__ import annotations

RELATION_TYPES: tuple[str, ...] = (
    "cites",         # 引用：A 引用了 B 的内容/数据/结论
    "extends",       # 延续：A 在 B 的基础上继续推进
    "contrasts",     # 对比：A 与 B 对同一问题给出不同答案
    "supports",      # 佐证：A 的数据/结论支持 B 的主张
    "prerequisite",  # 前置：读懂 A 需要先掌握 B
    "same_topic",    # 同主题：讨论同一对象但无明确因果
    "data_source",   # 数据来源：A 的数据来自 B
    "related",       # 兜底：确有关联但不属于以上任一类
)

RELATION_TYPE_LABELS: dict[str, str] = {
    "cites": "引用",
    "extends": "延续",
    "contrasts": "对比",
    "supports": "佐证",
    "prerequisite": "前置",
    "same_topic": "同主题",
    "data_source": "数据来源",
    "related": "相关",
}

RELATION_TYPE_DIRECTED: dict[str, bool] = {
    "cites": True,
    "extends": True,
    "contrasts": False,
    "supports": True,
    "prerequisite": True,
    "same_topic": False,
    "data_source": True,
    "related": False,
}

RELATION_TYPE_ALIASES: dict[str, str] = {
    "引用": "cites", "参考": "cites", "reference": "cites", "citation": "cites",
    "延续": "extends", "扩展": "extends", "follow_up": "extends", "extension": "extends",
    "对比": "contrasts", "比较": "contrasts", "comparison": "contrasts", "contrast": "contrasts",
    "佐证": "supports", "支持": "supports", "印证": "supports", "support": "supports",
    "evidence": "supports",
    "前置": "prerequisite", "基础": "prerequisite", "background": "prerequisite",
    "同主题": "same_topic", "相同主题": "same_topic", "topic": "same_topic",
    "similar": "same_topic",
    "数据来源": "data_source", "数据源": "data_source", "source": "data_source",
    "dataset": "data_source",
    "相关": "related", "关联": "related", "relation": "related",
}

EDGE_ORIGINS: tuple[str, ...] = ("ai", "manual")

_RELATION_SET = frozenset(RELATION_TYPES)
_ALIAS_LOWER = {k.strip().lower(): v for k, v in RELATION_TYPE_ALIASES.items()}

# LLM 明确判定「两篇文档没有关系」时使用的输出，不能当成词表外类型兜底成 related。
NO_RELATION_TOKENS = frozenset({
    "none", "null", "no", "no_relation", "no-relation", "none_of_the_above",
    "irrelevant", "unknown", "无", "无关", "无关系", "没关系", "不相关", "没有",
})


def is_valid_relation_type(raw: object) -> bool:
    return isinstance(raw, str) and raw.strip().lower() in _RELATION_SET


def normalize_relation_type(raw: object) -> str | None:
    """规范化 LLM 输出：大小写不敏感、去空白、支持中英文别名。

    与 TS ``RelationExtractService.normalizeRelationType`` 一致：无法归一化时返回
    ``None``；调用方（``judge_pair``）再决定是丢弃还是落 ``related`` 兜底。
    """
    if not isinstance(raw, str):
        return None
    stripped = raw.strip()
    low = stripped.lower()
    if low in _RELATION_SET:
        return low
    return _ALIAS_LOWER.get(stripped) or _ALIAS_LOWER.get(low)


def is_no_relation(raw: object) -> bool:
    return isinstance(raw, str) and raw.strip().lower() in NO_RELATION_TOKENS


def directed_for(relation_type: str) -> bool:
    return RELATION_TYPE_DIRECTED.get(relation_type, False)


def label_for(relation_type: str) -> str:
    return RELATION_TYPE_LABELS.get(relation_type, relation_type)


__all__ = [
    "RELATION_TYPES", "RELATION_TYPE_LABELS", "RELATION_TYPE_DIRECTED",
    "RELATION_TYPE_ALIASES", "EDGE_ORIGINS", "NO_RELATION_TOKENS",
    "is_valid_relation_type", "normalize_relation_type", "is_no_relation",
    "directed_for", "label_for",
]
