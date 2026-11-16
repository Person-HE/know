"""关系判定提示词构造器。

对应归档设计 ``RelationPromptBuilder.buildRelationJudgmentPrompt``。
硬约束：只依据给出的两段正文判定；不得引入外部知识；输出严格 JSON；
无法依据正文确认关系时必须输出 ``relationType: "none"``。
"""
from __future__ import annotations

from know_rag.graph.enums import RELATION_TYPES, RELATION_TYPE_LABELS

SYSTEM_PROMPT = """你是本地知识库的「文档关系判定器」。

工作原则（必须遵守）：
1. 只依据用户给出的两段【文档正文】判断它们之间的关系，不得使用外部知识或猜测。
2. 正文里没有明确依据时，必须判定为 none，宁可不连边，也不许编造关系。
3. 只输出一个 JSON 对象，不要 Markdown 代码块、不要解释、不要多余文字。
4. description 必须能在这两段正文中找到依据，用中文写，不超过 60 字；
   必须写出两篇文档的**真实文件名**（形如「01_bge_embedding.md 延续了 00_rag_overview.md」），
   不许用「文档A」「文档B」「前者」「后者」这类占位称呼。
5. confidence 是 0 到 1 之间的小数，表示你对这条判断的确信程度。

JSON 结构：
{"relationType": "<类型或 none>", "confidence": 0.0, "description": "<中文依据>"}
"""

def _desc(t: str) -> str:
    return {
        "cites": "A 明确引用了 B 的内容、数据或结论",
        "extends": "A 在 B 的基础上继续展开或推进同一议题",
        "contrasts": "A 与 B 对同一问题给出不同甚至相反的答案",
        "supports": "A 的数据或结论为 B 的主张提供佐证",
        "prerequisite": "读懂 A 需要先掌握 B 中的概念或方法",
        "same_topic": "两篇讨论同一对象或主题，但没有明确因果与引用",
        "data_source": "A 使用的数据、表格或样本来自 B",
        "related": "确有语义关联，但不属于以上任何一种",
    }[t]


_TYPE_DEFINITIONS = "\n".join(
    f"- {t}（{RELATION_TYPE_LABELS[t]}）：{_desc(t)}" for t in RELATION_TYPES
)


USER_TEMPLATE = """请判断下面两篇文档之间的关系。

可选关系类型（只能从这 8 个里选一个，或输出 none 表示无关）：
{types}

【文档 A】文件名：{name_a}
{text_a}

【文档 B】文件名：{name_b}
{text_b}

注意：relationType 描述的是「A 相对 B」的关系；有向类型要按 A→B 的顺序判断。
只输出 JSON 对象。"""


def build_relation_judgment_prompt(
    name_a: str, text_a: str, name_b: str, text_b: str,
) -> tuple[str, str]:
    """返回 ``(system, user)``，可直接送给支持 system/user 分离的聊天接口。"""
    user = USER_TEMPLATE.format(
        types=_TYPE_DEFINITIONS,
        name_a=name_a, text_a=text_a,
        name_b=name_b, text_b=text_b,
    )
    return SYSTEM_PROMPT, user


__all__ = ["SYSTEM_PROMPT", "USER_TEMPLATE", "build_relation_judgment_prompt"]
