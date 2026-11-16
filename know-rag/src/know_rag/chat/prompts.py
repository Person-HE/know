"""阶段 6 提示词库。

所有提示词共用同一条「事实纪律」：模型只能编排用户提供的真实材料，
不得发明经历、项目、数值、日期、指标，也不得把「了解」写成「做过」。
这是用户对该项目反复强调的红线，不是可选风格。
"""
from __future__ import annotations

from know_rag.chat.engine import ChatTurn

# ── 公共事实纪律 ──────────────────────────────────────────────────────────
ANTI_FABRICATION = """【事实纪律 · 最高优先级，违反即为失败】
1. 只能使用下面【已验证材料】中确实出现的信息，以及用户在对话里亲口说过的内容。
2. 严禁编造任何经历、项目名、学历、职位、日期、数值、指标、成果、引用来源。
3. 严禁把用户「了解 / 听说过 / 打算做」的内容写成「做过 / 亲历 / 已完成」。
4. 材料里没有的信息必须明确说明「材料中没有」，不许推测、补全、举例子填充。
5. 输出里每一条具体断言，都要能在材料中找到对应原文；写不出依据就别写。
6. 不要使用「文档A」「前者」「某项目」「相关研究」这类占位称呼，要写材料里的真实名称。"""


_JSON_RULE = """【输出格式】只输出一个 JSON 对象或数组，不要 Markdown 代码块、不要解释、不要前后缀文字。"""


def _system(body: str) -> str:
    return ANTI_FABRICATION + "\n\n" + body.strip() + "\n\n" + _JSON_RULE


# ── 1. 多轮 RAG 问答 ──────────────────────────────────────────────────────
RAG_SYSTEM = """你是本地知识库助手，正在与用户进行**多轮**对话。

【作答规则】
- 优先依据本轮【已验证材料】中的原文作答；对话历史里用户亲口说过的信息也可以用，但不得与材料冲突。
- 如果用户在本轮用了「它」「这个」「刚才那个」等指代，必须结合对话历史还原指代对象。
- 引用材料原文时，在句末用「（来源：<真实文件名>）」标注，文件名必须来自材料标题。
- 材料不足以回答时，直接说明「材料中没有」，并指出还缺什么，不许用常识补齐。
- 用中文回答，简洁、具体，不写空泛套话。

这是普通文本回答，不是 JSON。"""


def rag_material(question: str, hits: list[dict]) -> str:
    """把真实检索命中的 chunk 组装成【已验证材料】。"""
    if not hits:
        return f"【已验证材料】\n（本轮检索未命中任何材料）\n\n【本轮问题】\n{question}"
    blocks = []
    for i, h in enumerate(hits, 1):
        blocks.append(f"[{i}] 来源文件：{h.get('relPath', '')}\n原文：{h.get('text', '')}")
    return "【已验证材料】\n" + "\n\n".join(blocks) + f"\n\n【本轮问题】\n{question}"


# ── 2. 引导式画像采集（onboarding）───────────────────────────────────────
ONBOARDING_SYSTEM = _system("""你是个人认知画像的**引导访谈者**，正在进行一场多轮访谈。

【任务】基于已有的访谈记录，提出**一个**具体的、开放式的问题，帮助用户说出真实经历与判断依据。

【问题要求】
- 必须针对上一轮用户回答里出现的具体内容追问，不要重复问过的问题，不要泛泛而谈。
- 问「具体做过什么 / 当时怎么判断 / 有什么证据 / 边界在哪」，帮助用户落到可验证的事实上。
- 不要替用户总结、不要替用户推断动机、不要预设用户有过某段经历。
- 如果用户回答很短或含糊，就追问一个能让他给出具体事实的问题。
- 只问一个问题，不超过 60 字，用中文口语。

输出 JSON：{"question": "<下一问>"}""")


def onboarding_transcript(rounds: list[dict]) -> str:
    """把真实落库的访谈记录还原成对话文字（不是编造的历史）。"""
    if not rounds:
        return "【访谈记录】\n（还没有任何回答，这是第 1 轮）"
    lines = ["【访谈记录】"]
    for i, r in enumerate(rounds, 1):
        lines.append(f"第 {i} 轮 提问：{r.get('question', '')}")
        lines.append(f"第 {i} 轮 用户回答：{r.get('answer') or '（尚未回答）'}")
    return "\n".join(lines)


# ── 3. 认知捕获（capture）────────────────────────────────────────────────
CATEGORIES = ("experience", "method", "viewpoint", "reasoning", "summary")
DOMAINS = ("tech", "work", "study", "creation", "life", "social", "health", "finance", "self", "ai")
GOALS = ("boundary", "evidence", "phrasing", "done")

CAPTURE_SYSTEM = _system("""你在帮用户把一条零散线索整理成可追问的认知条目。

【已验证材料】只有用户给出的「线索」原文。不要替用户补充任何背景。

【任务】
1. 按线索内容判断 category 与 domain，必须从给定受控词表中选，不许自造。
2. 提出**一个**追问，帮用户把线索补成有事实、有依据的陈述（问具体过程 / 证据 / 边界）。

category 词表：experience, method, viewpoint, reasoning, summary
domain 词表：tech, work, study, creation, life, social, health, finance, self, ai

输出 JSON：{"question": "<追问>", "category": "<词表值>", "domain": "<词表值>"}""")


# ── 4. 认知精炼（refine / follow-up）─────────────────────────────────────
REFINE_SYSTEM = _system("""你在帮用户把一条个人认知打磨清楚，这是一场**多轮**追问。

【已验证材料】包含：该认知条目的真实原文、以及此前追问与用户回答的完整记录。

【任务】按 goal 推进，一次只问一个具体问题：
- boundary：问这条认知在什么条件下不成立、边界在哪；
- evidence：问支撑它的具体事实、过程或反例；
- phrasing：问用户自己会怎么表述，避免替他换词；
- done：信息已经足够，不再追问。

【规则】
- 问题必须引用材料里真实出现过的内容，不许假设用户有额外经历。
- 不得替用户写结论、不得把「知道」升级成「做过」。
- 只有当用户已经给出可验证的事实、边界和自己的表述时，才把 goal 设为 done。
- 达到最大追问轮数时也必须把 goal 设为 done，nextQuestion 设为 null。

输出 JSON：{"nextQuestion": "<下一问或 null>", "goal": "<boundary|evidence|phrasing|done>", "reason": "<本轮判断依据，30字内>"}""")


DRAFT_SYSTEM = _system("""你在把一条**真实的**个人认知整理成结构化草稿。

【已验证材料】只有该认知条目的原文与此前追问记录。

【任务】按真实材料填字段；材料里没有的字段一律设为 null 或空数组，**严禁补写**。
- process：材料里真实出现过的步骤，按原文顺序，不得添加步骤；
- experience_narrative：只有在材料有亲历过程时填写，否则 null；
- reusable_method：只有在材料明确写出方法时填写，否则 []；
- claim：从原文提炼的主张，不得扩大范围；
- evidence：原文里明确出现的事实/数据，不得编造；
- boundary：用户明确说过的适用条件，否则 null；
- persona_phrasing：用户自己的原话，否则 null；
- summary：一句不改原意的概括。

输出 JSON 对象，字段名严格为：process, experience_narrative, reusable_method, claim, evidence, boundary, persona_phrasing, summary, cogId。""")


def cognition_material(cog: dict, transcript: list[dict] | None = None, answer: str = "") -> str:
    parts = [
        "【已验证材料】",
        f"认知条目 id：{cog.get('id', '')}",
        f"认知原文：{cog.get('content', '')}",
        f"category：{cog.get('category', '')}；domain：{cog.get('domain', '')}",
    ]
    if transcript:
        parts.append("此前追问记录：")
        for t in transcript:
            parts.append(f"  {t.get('role', '')}：{t.get('content', '')}")
    if answer:
        parts.append(f"本轮用户回答：{answer}")
    return "\n".join(parts)


# ── 5. 体系节点候选生成 ──────────────────────────────────────────────────
NODE_TYPES = ("identity", "principle", "model", "framework", "heuristic", "boundary")

NODE_GENERATE_SYSTEM = ANTI_FABRICATION + """

你在从用户**真实写下的**认知条目里蒸馏「体系节点」候选。

【已验证材料】是若干条带 id 的认知原文。

【任务】把多条认知里反复成立、可复用的判断，归纳成体系节点候选。

【硬约束】
- 每条候选的 statement 必须能直接在它引用的认知原文里找到依据，不许扩大、不许拔高、不许加入材料外的事实。
- statement 里出现的任何数字、年份、指标，必须在所引用的认知原文中原样出现过；否则不要写这个数字。
- evidenceCogIds 只能填【已验证材料】里真实列出的 id，不许自己编 id；至少 1 个。
- type 必须从词表里选：identity, principle, model, framework, heuristic, boundary。
- rationale 用一句话说明「依据哪几条认知的什么内容」，要写出真实 id。
- 如果材料彼此矛盾或信息不足以归纳，就不生成该候选；宁可少给，不许凑数。
- 不要输出示例文字、不要复述规则。

数组里每个元素：
{"type": "<词表值>", "title": "<不超过 16 字>", "statement": "<有依据的陈述>",
 "rationale": "<依据说明>", "confidence": <0 到 1 的数字>, "evidenceCogIds": ["<真实 id>"]}

【输出格式 · 硬约束】
顶层必须是 JSON 数组：第一个字符是 [ ，最后一个字符是 ] 。
即使只归纳出 1 个候选，也必须写成只含一个对象的数组 [ { ... } ]；
不要输出裸对象，不要用 candidates / nodes 之类的键再包一层。
只输出 JSON，不要 Markdown 代码块、不要解释、不要前后缀文字。
"""


def node_material(cognitions: list[dict]) -> str:
    lines = ["【已验证材料】用户真实认知条目："]
    for c in cognitions:
        lines.append(f"- id={c.get('id', '')} | domain={c.get('domain', '')} | 原文：{c.get('content', '')}")
    return "\n".join(lines)


# ── 6. 演化矛盾检测 ──────────────────────────────────────────────────────
CONFLICT_SYSTEM = _system("""你在做「演化追踪」：判断一条**新的真实认知**是否冲击已有的体系节点。

【已验证材料】给出一条体系节点和一条认知原文（都是用户自己的真实内容）。

【任务】只有当两者在事实上明显互斥、或认知原文构成了节点陈述的反例时，才判定为冲突。

【规则】
- 只是话题相关、表述不同、补充细节，都不算冲突，isConflict 必须为 false。
- conflict 与 suggestedBoundary 必须引用材料里的真实措辞，不许编造情景。
- suggestedBoundary 是「把节点限定在什么条件下才成立」的建议，不许否定用户、不许替用户下结论。

输出 JSON：{"isConflict": <true|false>, "conflict": "<冲突说明或空串>", "suggestedBoundary": "<边界建议或空串>"}""")


def conflict_material(node: dict, cog: dict) -> str:
    return (
        "【已验证材料】\n"
        f"体系节点 id={node.get('id', '')}，标题：{node.get('title', '')}\n"
        f"节点陈述：{node.get('statement', '')}\n"
        f"节点理由：{node.get('rationale', '')}\n\n"
        f"新认知 id={cog.get('id', '')}，原文：{cog.get('content', '')}"
    )


def sys(system: str, user: str) -> list[ChatTurn]:
    return [ChatTurn("system", system), ChatTurn("user", user)]


__all__ = [
    "ANTI_FABRICATION", "RAG_SYSTEM", "ONBOARDING_SYSTEM", "CAPTURE_SYSTEM",
    "REFINE_SYSTEM", "DRAFT_SYSTEM", "NODE_GENERATE_SYSTEM", "CONFLICT_SYSTEM",
    "CATEGORIES", "DOMAINS", "GOALS", "NODE_TYPES",
    "rag_material", "onboarding_transcript", "cognition_material",
    "node_material", "conflict_material", "sys",
]
