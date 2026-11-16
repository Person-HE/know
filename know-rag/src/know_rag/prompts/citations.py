"""卡 19 第四步：引用校验——把「有引用样式」升级成「引用可验证」。

TS 版前三步都有（提取编号、抽 cid、对着召回集合看），唯独没有第四步：
`ChatService.ts:74-77` 校验出的非法引用只 `log.warn`，脏引用照样返回给用户。
合规审计要的是后者——所以这里非法引用**必须改变返回内容**，二选一：

- `strip`（默认）：从答案文本里剥掉非法编号标记，保留合法引用。答案大体能用，
  只是不再给没依据的句子背书。
- `refuse`：整条回退成拒答文案。严格场景（医疗/法务式知识库）选它。

策略进 config（`citation_invalid_policy`），不写在调用点上——同一条纪律：
业务码不许就地拍行为参数。拒答文案走模板登记（`fallback_refusal_v1`），
它的措辞是要给用户看的，同样得能版本化。

边界（阶段 8 流式会撞上的那条）：**cid 校验只能在流结束时做**——
半截的 `[1` 不是引用也不是非法，中途逐 token 判会把正确答案打成脏引用。
本模块的函数都按「完整文本」设计，天然避开这条；流式层要在 done 事件后统一调。
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from know_rag.config import get_settings
from know_rag.prompts import registry

_NUM_REF = re.compile(r"\[(\d{1,3})\]")


@dataclass
class CitationReport:
    """一次校验的完整账：谁合法、谁非法、做了什么、剥完剩什么、有没有「一条都没引」。"""

    valid: list[int] = field(default_factory=list)
    illegal: list[int] = field(default_factory=list)
    action: str = "strip"  # keep（没动手）| strip | refuse
    text: str = ""  # 处理后的答案文本（refuse 时为拒答文案）
    missing: bool = False  # 有材料、但返回文本里一条合法引用都没有


def extract_citation_numbers(text: str) -> list[int]:
    """按出现顺序抽 [n] 编号；重复保留（计数交给校验方，去重会丢「引用密度」信息）。"""
    return [int(m[1]) for m in _NUM_REF.finditer(text)]


def validate_citations(
    answer_text: str,
    *,
    n_materials: int,
    policy: str | None = None,
    missing_policy: str | None = None,
) -> CitationReport:
    """校验文本里的 [n] 是否真的指向本轮带进上下文的资料（1..n_materials）。

    越界即非法——模型引用 [7] 而资料只有 5 块，它要么在编，要么在引用
    上一轮的记忆；两种都不能让用户看见一个指向不存在出处的链接。

    两栏策略分开是有原因的：`policy` 管「写了但写错」，`missing_policy` 管
    「一条都没写」。顺序是先处理非法（剥掉或拒答），**再**看剩下的文本里还有没有
    合法引用——全被剥光的情况既算非法也算缺失，只按缺失的处置走，
    因为对用户来说此刻的问题已经是「没依据」而不是「依据编号错了」。
    """
    if policy is None:
        policy = get_settings().citation_invalid_policy
    if missing_policy is None:
        missing_policy = get_settings().citation_missing_policy

    nums = extract_citation_numbers(answer_text)
    illegal = [n for n in nums if not 1 <= n <= n_materials]
    if illegal:
        if policy == "refuse":
            return CitationReport(
                valid=[n for n in nums if 1 <= n <= n_materials],
                illegal=illegal,
                action="refuse",
                text=registry.get("fallback_refusal").system,
            )
        text = _strip_nums(answer_text, set(illegal))
        action = "strip"
    else:
        text = answer_text
        action = "keep"

    valid = [n for n in extract_citation_numbers(text) if 1 <= n <= n_materials]
    missing = n_materials > 0 and not valid
    if missing and missing_policy == "refuse":
        return CitationReport(
            valid=[], illegal=illegal, action="refuse", text=registry.get("fallback_refusal").system
        )
    return CitationReport(valid=valid, illegal=illegal, action=action, text=text, missing=missing)


def _strip_nums(text: str, illegal: set[int]) -> str:
    """只剥非法编号，合法编号原样保留，再把剥完留下的空档收一下。

    空档在标点的**前面**而不是后面——「一句 [9]。」剥掉 [9] 得到「一句 。」，
    这里曾写过 `([。；！？])\\s+`（管的是标点之后的空格），方向反了，
    结果是文本里留着「一句 。」这种脏空格。用 `[ \\t]` 而不是 `\\s`：
    换行是段落结构，不能因为「看起来多余」就吃掉。
    """

    def repl(m: re.Match[str]) -> str:
        return "" if int(m[1]) in illegal else m[0]

    out = _NUM_REF.sub(repl, text)
    out = re.sub(r"[ \t]+(?=[。；！？，、])", "", out)
    return re.sub(r"[ \t]{2,}", " ", out).strip()
