"""领域数据类型。与 `ports.py` 分开：这里是「是什么」，那里是「谁能干什么」。"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

Role = Literal["system", "user", "assistant", "tool"]
Source = Literal["vec_chunks", "vec_personal", "bm25", "rrf_fused", "rerank"]


@dataclass(frozen=True)
class ChatMessage:
    role: Role
    content: str
    # tool 角色专用：回灌工具结果必须带 tool_call_id，模型才能把结果对回
    # 它发起的那次调用。不填 None 是刻意的（缺省和显式空是两回事）。
    tool_call_id: str | None = None
    # assistant 角色专用：回灌「模型要调工具」那条消息时必须原样带上它声明的
    # tool_calls——OpenAI 语义里 tool 消息必须挂在带 tool_calls 的 assistant 消息
    # 后面，缺了这截，严格端点直接 400，宽松端点则模型对不上结果是谁的。
    tool_calls: tuple[ToolCall, ...] | None = None


@dataclass(frozen=True)
class ToolCall:
    """模型发起的一次工具调用。arguments 保持**原始 JSON 字符串**：
    解析失败也是事实（模型吐了坏参数），裁决权在 dispatch 层，不在这里静默吞。"""

    name: str
    arguments_json: str
    id: str = ""


@dataclass
class TokenUsage:
    """用量记账。TS 版把它存进单条消息（ChatService.ts:88-93）但没有聚合，
    所以「成本失控」红线只能靠人肉看单条。聚合在阶段 8 的 stats 接口做。"""

    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0

    @property
    def is_over_cost_gate(self) -> bool:
        from know_rag.config import get_settings

        return self.total_tokens > get_settings().cost_confirm_threshold_tokens


@dataclass
class AssistantTurn:
    """带工具调用能力的一次模型回复。content 与 tool_calls 可以同时存在
    （模型边说话边调工具），也可以都为空（坏输出，交给调用方按卡 18 处理）。"""

    content: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)
    usage: TokenUsage = field(default_factory=TokenUsage)
    elapsed_ms: float = 0.0


@dataclass
class ChatResult:
    content: str
    usage: TokenUsage
    elapsed_ms: float = 0.0


@dataclass
class Hit:
    """一条召回结果。start_offset/end_offset 是阶段 6「相邻块合并」的前提条件——
    TS 版已经在写（ChunkService.ts:56-57）但没用到，属于「基础设施已备、能力没做」。

    `kb_id` 是 int 不是 str：它在 `documents.kb_id` 里就是 INTEGER，
    请求体里 `AskIn.kb_id` 也是 `int = Field(ge=1)`。原先这里标成 str，
    于是同一个字段在三层各有类型——阶段 2 建 vec0 表时按 str 写会撞
    「INTEGER NOT NULL」，正好把这个不一致逼了出来（DEVLOG 阶段 2 有记录）。
    """

    chunk_id: str
    doc_id: str
    kb_id: int
    text: str
    score: float
    source: Source
    start_offset: int = 0
    end_offset: int = 0
    page_no: int | None = None

    def extend(self, other: Hit) -> "Hit":
        """与相邻块合并（同 doc 且区间相接）。

        重叠区只留一份：overlap_chars = max(0, self.end_offset - other.start_offset)，
        从 other.text 的该偏移之后开始拼接。这正是阶段 6「同信息不再烧三份 token」的实现要点。
        合并后 cid 取拼接串，保证一条引用能回溯到原来两块。
        """
        if other.doc_id != self.doc_id:
            raise ValueError(f"跨文档不允许合并: {self.doc_id} vs {other.doc_id}")
        overlap = max(0, self.end_offset - other.start_offset)
        merged_text = self.text + other.text[min(overlap, len(other.text)) :]
        return Hit(
            chunk_id=f"{self.chunk_id}+{other.chunk_id}",
            doc_id=self.doc_id,
            kb_id=self.kb_id,
            text=merged_text,
            score=max(self.score, other.score),
            source=self.source,
            start_offset=self.start_offset,
            end_offset=other.end_offset,
            page_no=self.page_no,
        )


@dataclass
class RetrievalResult:
    hits: list[Hit] = field(default_factory=list)
    # degraded=True 是「显式声明的降级」，与「什么都没召回到」区分开。见 errors.py 顶部纪律。
    degraded: bool = False
    degrade_reason: str | None = None
    embed_ms: float = 0.0
    search_ms: float = 0.0
    total_ms: float = 0.0

    @property
    def is_empty(self) -> bool:
        return not self.hits
