# ⚠ 本文件是 AI 代写的**参考答案**：卡 14（预算分配）是本人的手写目标。
# 用法：先照规格读懂每一段的「为什么」，再合上屏幕自己重写一遍，
# tests/test_context_budget.py 就是重写的验收标准——红的绿了才算你的。
"""卡 14：预算分配——上下文长度不是「截断」问题，是「分配」问题。

卡 14 的病因原话（翻译成机制）：prompt 超长时服务端从**尾部**截断，
恰好截没的是最新召回的块和用户的原始问题，而且**不报错**——
「检索很好但答案差」由此产生，事后无从分辨。所以这里的设计全部围绕
「截哪里必须是显式决定」：

1. `Budget`：窗口先做**分配**——输出、工具 schema、系统提示、记忆、历史各划走
   自己的额度，剩下的才是检索块的钱（`for_chunks`）。分配不进去、只顾塞块，
   等于让检索层无限透支别的层。
2. `pack`：块按**分数降序**装（输入序即名次序，检索层保证）；装不满一块时，
   剩余额度 ≥ 尾块下限才收半个块，否则停——半块是终点，半块之后再收低分块
   会让「更差的块排在被截的块后面」，引用回溯直接乱掉。
3. `truncate_to_tokens`：按 token 上限二分裁前缀，**保证结果不超上限**。
   按比例直砍一刀是错的——cl100k 对中文不是线性，砍完仍可能超长。
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

from know_rag.config import Settings, get_settings
from know_rag.context.tokens import count_tokens
from know_rag.domain.types import Hit


@dataclass(frozen=True)
class Budget:
    """一次问答的窗口分配。单位：token。

    各字段出处见 config.py 的 ctx_* 注释（沿用 TS 规范、标着「待扫参」的态不变）；
    这里只负责**算术**，不负责拍数。
    """

    window_tokens: int
    output_reserve: int
    tool_schema: int
    system: int
    memory: int
    history: int

    @property
    def for_chunks(self) -> int:
        """分完固定额度后，检索块能用的钱。

        负数不是「给 0」而是配置错误：各预留加起来超过窗口，说明这一档窗口
        根本装不下这套分配——必须炸在**分配层**，而不是让检索层拿到 0 后
        产出「召回正常但上下文全空」的哑谜。
        """
        rest = (
            self.window_tokens
            - self.output_reserve
            - self.tool_schema
            - self.system
            - self.memory
            - self.history
        )
        if rest < 0:
            raise ValueError(
                f"预算分配超出窗口：window={self.window_tokens}，"
                f"预留合计={self.window_tokens - rest}"
                f"（输出{self.output_reserve}+工具{self.tool_schema}+"
                f"系统{self.system}+记忆{self.memory}+历史{self.history}）"
            )
        return rest

    @classmethod
    def from_settings(cls, s: Settings | None = None) -> Budget:
        s = s or get_settings()
        return cls(
            window_tokens=s.ctx_window_tokens,
            output_reserve=s.ctx_output_reserve,
            tool_schema=s.ctx_tool_schema,
            system=s.ctx_system,
            memory=s.ctx_memory,
            history=s.ctx_history,
        )

    def as_trace_dict(self) -> dict[str, int]:
        """落 trace 用的扁平行（assemble 会把它塞进 trace['budget']）。"""
        return {
            "window": self.window_tokens,
            "output_reserve": self.output_reserve,
            "tool_schema": self.tool_schema,
            "system": self.system,
            "memory": self.memory,
            "history": self.history,
            "for_chunks": self.for_chunks,
        }


@dataclass
class KeptChunk:
    """一块真正进了上下文的召回。truncated=True 表示是被裁的半块。"""

    hit: Hit
    text: str
    tokens: int
    truncated: bool = False


@dataclass
class PackResult:
    kept: list[KeptChunk] = field(default_factory=list)
    dropped: list[Hit] = field(default_factory=list)
    used_tokens: int = 0


def truncate_to_tokens(
    text: str,
    max_tokens: int,
    *,
    counter: Callable[[str], int] = count_tokens,
) -> str:
    """裁出满足 max_tokens 的**最长前缀**。保证 counter(结果) <= max_tokens。

    二分而不是「按 len/counter 比例砍一刀」：比例砍对英文近似成立，对 cl100k
    下的中文普遍低估（多字节合并规则非线性），砍完还超就白截了。二分代价是
    O(log n) 次编码——块最长一两千字，十几次 encode，微秒级。
    """
    if max_tokens <= 0 or not text:
        return ""
    if counter(text) <= max_tokens:
        return text
    lo, hi = 0, len(text)  # lo: 已知合规的最大长度；hi: 已知超限的最小长度
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if counter(text[:mid]) <= max_tokens:
            lo = mid
        else:
            hi = mid
    return text[:lo]


def pack(
    hits: Sequence[Hit],
    *,
    limit_tokens: int,
    tail_min_tokens: int | None = None,
    counter: Callable[[str], int] = count_tokens,
) -> PackResult:
    """按分数降序（=输入序）把召回块装进 limit_tokens。

    三条规则，逐条对应「截哪里必须是显式决定」：
    - 整块装得下就装整块；
    - 装不下时，若剩余额度 ≥ tail_min_tokens（卡 14 定的 200），收这半块然后**停**；
      剩余不足下限就丢它及之后所有（宁缺毋滥：为 50 个 token 截半块，
      截出来的多半是半句话，烧引用名额还误导模型）；
    - 掉出的块全部记进 dropped——assemble 要把「谁被挤掉」落进 trace。

    tail_min_tokens=None 时从 Settings 取（业务码禁字面阈值的纪律）。
    """
    if tail_min_tokens is None:
        tail_min_tokens = get_settings().ctx_tail_min_tokens
    result = PackResult()
    stopped_at: int | None = None
    for i, hit in enumerate(hits):
        remaining = limit_tokens - result.used_tokens
        n = counter(hit.text)
        if remaining <= 0 or n > remaining:
            # 装不下整块：看尾块额度，够就收半块，不够就整体收尾
            if remaining >= tail_min_tokens:
                cut = truncate_to_tokens(hit.text, remaining, counter=counter)
                if cut:
                    result.kept.append(KeptChunk(hit, cut, counter(cut), truncated=True))
                    result.used_tokens += counter(cut)
                    # 半块已进 kept——dropped 必须从下一块起算，否则同一块
                    # 既「进了上下文」又「被挤掉」，trace 两条口径就打架了
                    stopped_at = i + 1
                    break
            stopped_at = i
            break
        result.kept.append(KeptChunk(hit, hit.text, n))
        result.used_tokens += n
    if stopped_at is None:
        stopped_at = len(hits)
    result.dropped = list(hits[stopped_at:])
    if limit_tokens <= 0:
        # 额度为零：全部算被挤掉，而不是「装了个空结果」——口径给报表要能对上
        result.kept = []
        result.dropped = list(hits)
        result.used_tokens = 0
    return result
