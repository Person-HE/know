"""装配：把检索结果按预算分配渲染成消息，并把**分配过程**落进 trace。

为什么装配和 trace 必须同层做：阶段 0 立起来的死因鉴别——一次烂答案有三种现象
完全相同的成因（没召回到 / 召回了但被预算截掉 / 拼装对了但模型无视引用）。
事后要分开，唯一办法是每次装配都留下「各段花了多少 token、哪些块被挤掉、
用户问题是否原样在」的账。没有这张账，可观测就是空话，所以 trace 不是本模块
的附属品，而是它和 messages 并列的第二产出。

一条铁律贯穿全模块（卡 14 的验收测试）：**用户原始问题永不被截**。
实现方式是「问题先记账」——chunks 的额度 = for_chunks − 问题的实际 token。
这与直觉相反的地方值得说清：宁可这轮一块资料都不带，也不能把问题截一半。
资料没了可以改问法重来，问题被截了连「他问了什么」都无从考证。

顺序也是设计：先清洗（近重复→相邻合并）再装箱。反过来（先装箱后去重）会让
被挤掉的重复块占着额度到死——清洗的意义就是把额度还给真正不同的信息。
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Any

from know_rag.context.budget import Budget, KeptChunk, PackResult, pack, truncate_to_tokens
from know_rag.context.dedup import dedup_near_duplicates, merge_adjacent
from know_rag.context.memory import trim_history
from know_rag.context.tokens import count_tokens
from know_rag.domain.types import ChatMessage, Hit
from know_rag.prompts.registry import Prompt


@dataclass
class AssembledContext:
    messages: list[ChatMessage]
    kept: list[KeptChunk]
    question: str
    trace: dict[str, Any] = field(default_factory=dict)

    @property
    def est_prompt_tokens(self) -> int:
        return sum(count_tokens(m.content) for m in self.messages)


def render_chunks_block(kept: Sequence[KeptChunk]) -> str:
    """编号引用块：`[n] (来源 chunk_id) 正文`。

    chunk_id 必须进正文而不是只留在 trace：模型引用 [2] 时，服务端要能凭
    [2] → chunk_id → documents.rel_path 把出处还给用户（阶段 8 的引用链路）。
    半块带「(截断)」标记——不给它标记，模型会把半句话当完整论据。
    """
    parts: list[str] = []
    for i, kc in enumerate(kept, 1):
        tag = "（截断）" if kc.truncated else ""
        parts.append(f"[{i}] (来源 {kc.hit.chunk_id}){tag}\n{kc.text}")
    return "\n\n".join(parts)


def assemble_context(
    *,
    question: str,
    hits: Sequence[Hit],
    system_prompt: str,
    memory_block: str = "",
    history: Sequence[ChatMessage] = (),
    budget: Budget | None = None,
    dedup_threshold: float | None = None,
    prompt: Prompt | None = None,
    counter: Callable[[str], int] = count_tokens,
) -> AssembledContext:
    """一次装配。所有裁剪都发生在**各自的额度内**，额度不够就少带料，不动问题。

    各段的裁剪规则为什么不同（这是本函数的核心决策，面试就问这个）：
    - chunks：分数降序装箱，挤掉的进 trace——检索质量的直接体现，可裁；
    - history：从最新往回留（`trim_history`），丢的是最老的——信息价值随时间衰减；
    - memory：超额只裁尾不打整丢——长期记忆丢一条的成本高于少读半句，
      且截断标记会让下游可查；
    - system：**不裁，超额只记 over_allocation 旗标**。系统提示词是我们自己的
      资产，被预算静默腰斩会产生「约束缺失型幻觉」（没引用规则了模型就瞎编出处），
      那是把工程问题转嫁成模型事故——超额是提示词层（阶段 7）的 bug，就该报给它；
    - question：先记账、永不裁（见模块 docstring）。

    `prompt` 参数是阶段 7 的接口：调用方从 registry 取到模板对象后传进来，
    装配层把它**的具体版本号落进 trace**。为什么在这儿落而不是在 LLM 调用处落：
    「答案质量差」要先分成「资料没拼对」和「提示词不对」两类，而这两类的证据
    在同一张 trace 上才可比——版本号和 chunk 数、question_tokens 同表，
    阶段 7 的 rag_v1 vs v2 对照才做得成（否则只能靠时间戳猜当时用的哪版）。
    """
    b = budget or Budget.from_settings()
    pre = list(hits)

    # ── 清洗：先近重复后相邻合并（顺序理由见模块 docstring）
    dd = dedup_near_duplicates(pre, threshold=dedup_threshold)
    cleaned = merge_adjacent(dd)

    # ── 装箱：问题先扣账，剩下的才是资料的钱
    question_tokens = counter(question)
    chunk_limit = max(0, b.for_chunks - question_tokens)
    packed: PackResult = pack(cleaned, limit_tokens=chunk_limit, counter=counter)

    kept_history = trim_history(history, b.history, counter=counter)

    memory_text = memory_block
    memory_truncated = False
    if memory_block and counter(memory_block) > b.memory:
        memory_text = truncate_to_tokens(memory_block, b.memory, counter=counter)
        memory_truncated = True

    system_over = counter(system_prompt) > b.system

    sys_content = system_prompt
    if memory_text:
        head = "[用户长期记忆，仅作背景，非本轮资料]"
        if memory_truncated:
            head += "（超额截断）"
        sys_content = f"{system_prompt}\n\n{head}\n{memory_text}"

    if packed.kept:
        materials = f"【参考资料】\n{render_chunks_block(packed.kept)}"
    else:
        # 显式告知「本轮无资料」比留空好：留空时模型倾向硬答，这正是拒答闸门
        # 想拦的行为；把「没有资料」写成事实，它才有不编的依据。
        materials = "【参考资料】（本轮没有可用资料，请如实说明无法从库中回答）"
    user_content = f"{materials}\n\n【问题】\n{question}"

    messages = [ChatMessage(role="system", content=sys_content)]
    messages.extend(kept_history)
    messages.append(ChatMessage(role="user", content=user_content))

    trace: dict[str, Any] = {
        "budget": b.as_trace_dict(),
        "question_tokens": question_tokens,
        "chunk_limit": chunk_limit,
        "input_chunks": len(pre),
        # 清洗段只记数量不记 id：合并块的 chunk_id 是 "a+b" 拼接串，
        # 与原始 id 无法一对一回指——要逐条回指得改 Hit 元数据结构，
        # 现阶段「掉了多少」就够定位问题（数量异常 = 语料重复度恶化）。
        "dedup_removed": len(pre) - len(dd),
        "merge_removed": len(dd) - len(cleaned),
        "kept": [
            {"chunk_id": kc.hit.chunk_id, "tokens": kc.tokens, "truncated": kc.truncated}
            for kc in packed.kept
        ],
        "budget_dropped": [h.chunk_id for h in packed.dropped],
        "history_kept": len(kept_history),
        "history_dropped": len(history) - len(kept_history),
        "memory_truncated": memory_truncated,
        "system_over_allocation": system_over,
        "est_prompt_tokens": sum(counter(m.content) for m in messages),
    }
    # 提示词身份落具体版本号，不落「最新」：阶段 7 的对照表要按版本分组统计，
    # 而「调用时 registry 里恰好第几版」这个事实过后无法反推（模板会加新版本）。
    if prompt is not None:
        trace["prompt"] = prompt.as_trace_row()
    return AssembledContext(messages=messages, kept=packed.kept, question=question, trace=trace)
