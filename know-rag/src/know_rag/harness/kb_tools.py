"""把检索链包成 agent 的第一个真工具（阶段 8 gate 2 的「agent loop 演示」底座）。

为什么工具只做「检索并编号」，不做「检索+回答」：agent loop 的价值就在
「看到第一次结果后决定下一步」，工具把答案也说了，loop 就退化成一次调用。
工具返回编号材料块（与 rag 提示词同一编号形态），模型自己决定要不要补查。

description 是写给模型的提示词（卡 20 的话在这里兑现）：说明「何时该用」
比说明「它是什么」更能防误选。
"""

from __future__ import annotations

from typing import Protocol

from know_rag.domain.types import Hit
from know_rag.harness.tools import ToolSpec


class SearchOnly(Protocol):
    """与 eval.runner.Retriever 同形的最小口：kb_tools 不想知道检索是哪一档。"""

    async def search(self, query: str, kb_id: int, k: int) -> list[Hit]: ...


def format_hits_for_agent(hits: list[Hit]) -> str:
    """编号材料块。空结果必须显式说「没有找到」而不是返回空串——
    空串回灌后模型会自己编一个「检索到了」的语境，这是编造的入口。"""
    if not hits:
        return "（无检索结果）资料中没有找到与该查询相关的内容。"
    blocks = [f"【{i}】({h.doc_id}/{h.chunk_id}) {h.text}" for i, h in enumerate(hits, 1)]
    return "\n\n".join(blocks)


def make_kb_search_tool(
    retriever: SearchOnly,
    *,
    kb_id: int,
    top_k: int = 8,
) -> ToolSpec:
    """绑定知识库与召回数的 kb_search 工具。kb_id 在装配期固定而不是暴露给模型：
    单用户单库的当前形态下，让模型选 kb 只会增加一个出错面。"""

    async def kb_search(query: str) -> str:
        hits = await retriever.search(query, kb_id, top_k)
        return format_hits_for_agent(hits)

    return ToolSpec(
        name="kb_search",
        description=(
            "在指定知识库中检索与查询相关的文档片段。何时用：需要查证资料原文、"
            "或第一次检索的关键词不理想需要换词重查时。何时不该用：与知识库主题"
            "无关的日常对话、或已经拿到足够材料之后。"
        ),
        parameters={
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "检索关键词或短语"},
            },
            "required": ["query"],
        },
        handler=kb_search,
    )
