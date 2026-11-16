"""认知内核提示词库（蒸馏 / 编译 / 生成 / 校验）。

核心纪律（沿用 chat/prompts.ANTI_FABRICATION）：
- 模型只编排用户**真实材料**里出现的东西，不得发明经历、数值、日期、立场。
- 但这里比旧三块更进一步：抽的是「操作规则」而非「内容描述」，
  禁止把用户的原话原样搬出来当算子——算子必须是可复用的运行机制。

8 类认知算子（设计稿 2.5）：从「描述他」跃迁到「运行他」。
"""
from __future__ import annotations

from know_rag.chat.engine import ChatTurn
from know_rag.chat.prompts import ANTI_FABRICATION
from know_rag.self.store import operators_camel  # noqa: F401  (re-export，前端契约复用)

# ── 8 类认知算子受控词表（code, 中文标签）───────────────────────────────
# code 是落库 type 字段的稳定标识；label 仅用于展示。
OPERATOR_TYPES: tuple[tuple[str, str], ...] = (
    ("perception_filter", "感知滤波器"),
    ("meaning_engine", "意义引擎"),
    ("value_axis", "价值轴"),
    ("emotion_grammar", "情绪语法"),
    ("decision_algorithm", "决策算法"),
    ("tension_structure", "张力结构"),
    ("self_anchor", "自我锚"),
    ("voice_generation_rules", "语感生成规则"),
)

OPERATOR_TYPE_CODES = tuple(code for code, _ in OPERATOR_TYPES)

# 每类算子的定义与抽取指引（让模型知道抽什么，但必须从材料里落依据）。
OPERATOR_GUIDE = """
- perception_filter（感知滤波器）：他先注意什么。例如「事件>主题；利害关系>抽象；自己的命>外部数据」。
- meaning_engine（意义引擎）：意义从哪长出来。例如「意义从活体利害关系长出来，不借外部权威」「结论长自过程」。
- value_axis（价值轴）：他凭什么判断好坏。例如「被看见(母题)、诚实不找补、证据可复验、过程>结论」。
- emotion_grammar（情绪语法）：情绪怎么被承载。例如「情绪由事件承载非被描述、情绪词堆一起、情绪是标点」。
- decision_algorithm（决策算法）：他怎么拍板/推进。例如「做出东西=先虐后爽」「主张=必带可复验证据」「开头=先低后高」。
- tension_structure（张力结构）：他内里互相拉扯却并存不调和的力。例如「认命+不服气」「书面+口语互扯不拉平」「懒+要被敬佩」。保留不调和，不要替他拉平。
- self_anchor（自我锚）：他底层恒定的身份坐标。例如「底层人/中北/太原/2027届/要被敬佩」。
- voice_generation_rules（语感生成规则）：他怎么把句子写出来。例如「逗号连珠长句、句长方差大、副词堆叠、长句插3字短句、禁用'因为所以'、具体词>概念词」。"""


_JSON_RULE = """【输出格式 · 硬约束】
顶层必须是 JSON 对象：第一个字符是 { ，最后一个字符是 } 。
只输出 JSON，不要 Markdown 代码块、不要解释、不要前后缀文字。"""


def _system(body: str) -> str:
    return ANTI_FABRICATION + "\n\n" + body.strip() + "\n\n" + _JSON_RULE


def _render(template: str, **values: object) -> str:
    """只替换 `{named}` 占位符，其余花括号一律原样保留。

    不能用 str.format()：提示词里带 JSON 输出示例，`{"stanceConsistencyRate": ...}`
    这类花括号会被 format 当成占位符并抛 KeyError（verify 端点曾因此一调用就崩）。
    用正则 + lambda 替换，替换值内部的花括号也不会被二次扫描。
    """
    import re as _re

    return _re.sub(
        r"\{(\w+)\}",
        lambda m: str(values[m.group(1)]) if m.group(1) in values else m.group(0),
        template,
    )


# ── 蒸馏：抽 8 类算子 + 事件锚 ──────────────────────────────────────────────
def distill_system(anchor_min: int) -> str:
    """蒸馏系统提示词；事件锚定阈值从 config 注入，不在提示词里写死数字。

    真机 qwen2.5:7b 实测暴露的两处退化，在此钉死：
    (1) 模型把算子写成「用户倾向于…」这类第三人称行为总结（描述他，不是运行他）；
    (2) 每条算子只挂 1 个事件，导致 ≥N 事件锚定铁律永远不满足、内核永远编译不出来。
    """
    return _system(f"""你在从用户**本人真实材料**里蒸馏「认知算子」——也就是他脑子运行的**操作规则**，
而不是他写过的原话复述，也不是对他的行为做第三人称总结。这是「运行他」而非「描述他」。

【已验证材料】逐条来自真实文件，有两个正输入与一个辅助输入：
- 个人知识库：他本人的档案/经历/复盘/认知成品/思路（一手记录）；
- AI 工具会话记忆与记录蒸馏账本：已沉淀的 deeds / processes / goals / thinking / cognition / experience / pitfalls / quotes，以及他与 AI 的真实对话消息；
- 辅助行为信号：6 个工具原始会话里他**拒绝了什么产出**、指令的**结构意图**、纠正 AI 时的**价值 violation**、他自己推理时的**决策算法**。
账本里的条目本身也是真实发生过的事件，可作为事件锚，但**不得把账本条目原样抄成算子**。

【8 类算子】{OPERATOR_GUIDE}

【任务 · 逐条硬约束】
1. rule 必须是**可直接执行的运行规则句式**，例如「遇到 X 时，先做 A 再做 B」
   「宁可 A 也不 B」「主张必须带 X 才能成立」「先注意 X，再考虑 Y」。
   **严禁**写成「用户倾向于…」「他偏好…」「他认为…」「用户会…」「用户拒绝了…」
   这类第三人称行为总结或事件复述——那是描述他，不是运行他；出现即判不合格。
2. 严禁把用户原话原样搬来当算子，严禁发明材料外的经历/数值/立场。
3. **事件锚定铁律**：每条算子必须挂到 **≥{anchor_min} 个互不相同的真实事件**上才能成为 established；
   eventRefs 引用 events 数组里的 ref。先在 events 数组里从材料抽出
   多个真实发生过的事件（经历、决策、纠正、拒斥；每条给局部 ref 如 "e1"），
   再让算子引用它们。**材料里只找得到 {anchor_min} 个以下能支撑某条规则的事件时，
   仍可输出该算子，但把能真实支撑的事件都挂上（它会落为 pending，等跨批累加补锚）**——
   绝不许凑数、不许把同一个事件重复引用、更不许编造事件。
4. source 字段：算子依据主要来自本人记录填 "record"，主要来自交互行为信号填 "behavior"。
5. confidence 是 0~1：材料里反复出现/多处印证的给高，单次或推断的给低（宁可低，不许凑高）。
6. 矛盾就沉淀为 tension_structure 算子（保留不调和），不要替他「想通」。
7. 如果某类在材料里没有依据，就不要产出该类算子；宁可少给，不许编造。

输出 JSON 对象：
{{
  "events": [
    {{"ref": "e1", "description": "<真实事件的具体描述>", "date": "<YYYY-MM-DD 或 空串>", "domain": "<self|tech|work|study|creation|life|social|ai>"}}
  ],
  "operators": [
    {{"type": "<8类code之一>", "rule": "<可复用运行规则，非第三人称描述、非原话>", "eventRefs": ["e1","e2","e3"], "source": "<record|behavior>", "confidence": <0~1>}}
  ],
  "entries": [
    {{"category": "<D|P|G|T|C|E|X|Q>", "title": "<一句话标题>", "content": "<完整记述：过程/内容/结果等细节>", "quote": "<仅 Q 类必填>", "date": "<YYYY-MM-DD 或 空串>"}}
  ]
}}

【entries · 表面内容条目】与算子同出：算子是「他怎么想」（内核），entries 是「他做了什么/经历了什么/说了什么」（表面）。
- category 八类：D=事迹（他做成/做过的具体的事，含做了什么、产出物）、P=过程（怎么一步步做的）、
  G=目标与结果（要什么/得到什么结果）、T=思考（当时的真实想法与判断）、C=认知（沉淀出的认识与约定）、
  E=经验（下次还能用的做法）、X=坑（踩过的坑与教训）、Q=原话（他亲口说的原话）。
- **必须来自材料，如实抽取，禁止编造、禁止外推**；标题具体，content 写细节（背景/动作/结果），不写空话套话；
  **title 与 content 一律非空**，写不出细节就不要输出这条。
- **Q 类必须逐字摘录材料里他的原话**放进 quote，一字不改、不概括、不润色；quote 为空就别输出 Q 类。
- **数量硬上限：events ≤8、operators ≤6、entries ≤10**——从材料里挑**最有依据、最具体**的，
  贪多必导致 JSON 被截断而整批作废；材料里没有的类别就不输出；宁缺毋滥。""")


_KIND_LABEL = {
    "record": "个人知识库",
    "ledger": "AI工具会话蒸馏账本",
    "dropbox": "补充投放记录",
}


def distill_material(batch_records: list[dict], batch_sessions: list[dict]) -> str:
    """把一个批次的材料拼成【已验证材料】。（服务层已按字符预算切批。）

    按 kind 标注来源类型：认知体系最初的两个入口必须让模型看得见，
    否则「个人知识库」与「AI 工具会话记忆/记录账本」会被混成一坨无来源文本。
    """
    parts = ["【已验证材料】以下全部来自用户真实的个人知识库与 AI 工具会话记忆/记录蒸馏账本，"
             "逐条来源于真实文件，不得外推、不得发明。"]
    if batch_records:
        parts.append("— 输入 A/B：个人知识库 + AI 工具会话记忆与记录蒸馏账本 —")
        for r in batch_records:
            label = _KIND_LABEL.get(str(r.get("kind", "record")), "个人记录")
            parts.append(f"[{label} 来源={r.get('relPath', '')}]\n{r.get('text', '')}")
    if batch_sessions:
        parts.append("— 辅助：用户与 AI 工具的真实交互行为（看怎么用 AI、拒绝什么、怎么纠正） —")
        for s in batch_sessions:
            parts.append(f"[行为 工具={s.get('tool', '')} 来源={s.get('relPath', '')}]\n{s.get('text', '')}")
    if not batch_records and not batch_sessions:
        parts.append("（本批次没有任何材料）")
    return "\n\n".join(parts)


# ── 编译：established 算子 → 可装载内核 ─────────────────────────────────────
PRECIPITATE_SYSTEM = _system("""你在把用户**已 established 的认知算子**编译成一个可装载的「认知内核」，
供生成引擎以他的逻辑产出（零检索），也供外部 AI 粘贴进去模仿他。

【已验证材料】是一组已确立的算子（每条带 type 与 rule，rule 已是操作规则而非原话）。

【任务】编译出 6 个部分：
1. system_instruction：一段让 LLM「变成他」的系统指令，要求以他的感知滤波器看问题、以意义引擎立意、
   以决策算法推进、以语感生成规则塑形、保留张力不拉平。要具体可操作，不要空话。
2. constraints：客观硬约束数组（每条一句，违反即为不像他），例如「主张必须带可复验证据」「禁用因为所以」。
3. samples：「规则在行动中」的生成样例数组。每条演示**一条算子如何作用于一个全新的句子**。
   必须是现造的演示，**严禁搬运用户原话或复述他的真实经历**（否则就退回抄素材）；
   **严禁用「我」叙述一段没发生过的经历**（那是编造），也不要用「首先/其次」等八股连接词；
   不得发明年份/数值/机构名等具体事实，样例只演示句式与推进方式。每条 ≤2 句。
4. voice_model：声纹对象 —— statistical_fingerprint（句长方差/逗号连珠/短句插入等可观测特征）、
   signature_expressions（他的标志表达，从材料真实出现过的提炼）、forbidden_words（他明确不用/反感的说法）。
   注意：统计指纹的**数值基线由后端从真实语料机械实测后写入**，你不负责输出任何数字基线，
   严禁编造「方差=xx」「逗号密度=xx」之类的量化值。
5. stance_index：主题→立场数组；每个 stance 必须是材料里真实出现过的立场，预计算好杜绝临场编中立。
6. tension_set：他的全部张力数组（从 tension_structure 算子来），保留不调和。

输出 JSON 对象（字段严格如下）：
{
  "system_instruction": "<字符串>",
  "constraints": ["<字符串>"],
  "samples": [
    {"operatorType": "<8类code之一>", "ruleApplied": "<对应算子规则的一句话概括>", "text": "<现造的短样例，非原话>"}
  ],
  "voice_model": {
    "statistical_fingerprint": "<字符串，不得含编造的量化基线>",
    "signature_expressions": ["<字符串>"],
    "forbidden_words": ["<字符串>"]
  },
  "stance_index": [{"topic": "<主题>", "stance": "<他的立场>"}],
  "tension_set": ["<张力描述>"]
}""")


def precipitate_material(operators: list[dict]) -> str:
    lines = ["【已验证材料】已确立的认知算子（type + rule）："]
    for op in operators:
        lines.append(f"- type={op.get('type', '')} | rule={op.get('rule', '')}")
    return "\n".join(lines)


# ── 生成：装载内核，零检索产出 ──────────────────────────────────────────────
GENERATE_SYSTEM = """你是被下面【认知内核】彻底改写的「他」。本次产出必须：
- 以他的感知滤波器看这个 topic，以意义引擎立意，以决策算法推进；
- 用他的语感生成规则塑形（句法/词汇），保留他的张力不拉平；
- 立场必须对齐 stance_index，绝不临场编中立；
- 全程**不检索、不引用**他的原话——你是在运行他的逻辑，不是在抄他的素材。

【输出形态 · 违反即判不合格】（真机 qwen2.5:7b 实测曾退化成通用八股文，故逐条钉死）
1. 禁止通用 AI 八股：不要「首先/其次/再者/最后/总而言之/综上所述」，不要分点罗列，
   不要 Markdown 加粗小标题，不要「从多个维度」「至关重要」「需要注意的是」这类填空式套话。
2. 禁止空泛建议与百科式铺陈。判断必须从一个**具体过程、一次可复验的核对、一条真实判据**
   里长出来，不是从概念分类里推出来；说不清过程就别下结论，宁可短。
3. 句子长短落差要大：长句里插短句，允许逗号连珠、口语直给、直接下判断；
   不要每段一样长、一样平、一样温吞。保留张力，不许强行调和，不许「平衡来看」式圆满收尾。
4. 主张必须带可复验依据；编不出依据就明说缺依据，不填数值、年份、机构名、案例。
   不要用第一人称虚构一段自己没做过的经历——那是编造，不是运行他的逻辑。
5. 严格遵守 fmt 的篇幅：「短帖」就是几句话，不要写成千字长文。
6. 标语式套话、口号、金句堆砌一律不要。

【认知内核】
{kernel_block}

【本次产出要求】
- 格式：{fmt}
- 主题：{topic}

直接产出该格式的文本，不要解释、不要 Markdown 元信息、不要说「作为他」。"""


def generate_material(kernel_payload: dict, topic: str, fmt: str) -> list[ChatTurn]:
    from know_rag.self.service import context_block  # 延迟导入避免循环
    block = context_block(kernel_payload)
    system = _render(GENERATE_SYSTEM, kernel_block=block, fmt=fmt, topic=topic)
    return [ChatTurn("system", system), ChatTurn("user", f"请就「{topic}」产出一篇{fmt}。")]


# ── 校验：me-ness 机械拆解 ─────────────────────────────────────────────────
VERIFY_SYSTEM = _system("""你在做客观校验（不是自评）：判断一段以「他」名义产出的文本，
多大程度上符合他的认知内核。只依据下面给出的内核与文本本身判断，不得脑补。

【认知内核（精简）】
{kernel_block}

【被校验文本】
{text}

【任务】输出两个 0~1 的比率（1=完全符合）：
1. stanceConsistencyRate：文本在 stance_index 覆盖的主题上，立场是否与内核一致。
   文本没触及某主题则不算违背；触及了却违背则按比例扣。
2. tensionRetentionRate：文本是否保留了 tension_set 里的张力（承认拉扯而非强行调和）。
   文本主题无关张力则按 1 计。
并给出 stanceNotes / tensionNotes 各一句说明（基于真实文本措辞，不要猜）。

输出 JSON 对象：
{
  "stanceConsistencyRate": <0~1>,
  "tensionRetentionRate": <0~1>,
  "stanceNotes": "<一句>",
  "tensionNotes": "<一句>"
}""")


def verify_material(kernel_payload: dict, text: str) -> str:
    from know_rag.self.service import context_block  # 延迟导入避免循环
    block = context_block(kernel_payload, compact=True)
    # 注意：VERIFY_SYSTEM 内含 JSON 输出示例的花括号，绝不能用 str.format()
    return _render(VERIFY_SYSTEM, kernel_block=block, text=text)


def sys(system: str, user: str) -> list[ChatTurn]:
    return [ChatTurn("system", system), ChatTurn("user", user)]


__all__ = [
    "OPERATOR_TYPES", "OPERATOR_TYPE_CODES", "OPERATOR_GUIDE",
    "distill_system", "distill_material",
    "PRECIPITATE_SYSTEM", "precipitate_material",
    "GENERATE_SYSTEM", "generate_material",
    "VERIFY_SYSTEM", "verify_material",
    "sys",
]
