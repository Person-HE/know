// src/server/draft-profile/constants/promptTemplates.ts
export const PROMPT_TEMPLATES = {
  document_rewrite: `你是一位专业的文档改写助手。请根据以下指令改写文档内容，保持原文结构和风格：
原始文档：
{original_content}
改写指令：{instruction}
请输出改写后的完整文档内容。`,

  profile_question: `你是一位用户画像构建助手。请根据以下信息生成一个开放式的提问，帮助了解用户的兴趣、偏好和需求：
历史对话：
{history}
已知标签：{tags}
请生成下一个问题：`,

  profile_tags: `你是一位用户画像分析助手。请根据以下对话记录，提取用户的关键标签（兴趣、技能、偏好等），以JSON数组格式输出：
对话记录：
{transcript}
请输出标签数组（最多20个标签）：`,

  // 必须带 {transcript}：否则多轮追问每轮拿到的 prompt 完全一致，会反复问同一个问题
  cognition_question: `你是一位认知引导助手。请根据用户的输入内容与已有追问对话，生成一个引导深入思考的新追问。
用户输入：{content}
用户画像标签：{tags}
已有追问对话：
{transcript}
要求：生成的追问必须区别于上面已经问过的内容，并承接用户上一次的回答继续深入。
请直接输出这个新追问：`,

  cognition_extract: `你是一位认知分析助手。请根据用户的认知记录和追问对话，提取关键洞察和结构化信息：
原始认知：{content}
追问对话：{transcript}
请以JSON格式输出结构化信息（包含 summary, themes, insights 字段）：`,

  // 线索唤醒：从一条经历/痕迹，生成"该引导哪一维度的认知 + 维度坐标 + 引导问题 "
  // 输出必须是严格 JSON：{ "question": "...", "category": "...", "domain": "..." }
  cognition_wake: `你是一位善于让用户"想起自己"的引导助手。用户给出一段经历或痕迹（可能只是一句零散的话），
你需要：1) 判断这段内容最可能沉淀为哪一类个人认知（五大类之一：experience/method/viewpoint/reasoning/summary）；
2) 判断它发生在哪个领域（tech/work/study/creation/life/social/health/finance/self/ai）；
3) 生成一个"引导深入"的提问，把这段零散的话逼成一条精确、可复用的个人认知。
线索：{clue}
用户画像标签：{tags}
只输出严格 JSON，不要输出任何其他文字：{"question":"...","category":"...","domain":"..."}`,

  // 统一沉淀：四层并列留存（过程 / 经历 / 经验 / 认知），禁止用观点覆盖经历叙事
  // 输出必须是严格 JSON
  cognition_condense: `你是一位个人沉淀助手。请把用户的一条记录及其追问对话，浓缩成四层并列结构。
这四层同等重要，都要保留，禁止用观点句覆盖经历叙事或过程细节：

1. process（过程要点）：事情如何展开、关键步骤、当时的权衡与转折，按时间或逻辑顺序列出
2. experience_narrative（经历叙事）：真实发生过什么——背景、关键节点、结果；严格基于原文，禁止杜撰
3. reusable_method（可复用经验）：可迁移的方法、踩坑规则、取舍原则、SOP；若无则给空数组
4. claim / evidence / boundary / persona_phrasing（认知层）：观点句、依据、何时不成立、用户口吻的一句表达

原始记录：{content}
追问对话：{transcript}
输出严格 JSON，仅包含以下字段：
{"process":["过程要点1","过程要点2"],"experience_narrative":"经历叙事（可多段）","reusable_method":["可复用经验1"],"claim":"观点句","evidence":["依据1"],"boundary":"何时不成立或边界","persona_phrasing":"用用户原话口吻浓缩的一句表达","summary":"一句话总结","themes":["主题1"],"insights":["洞察1"]}`,

  // 主题收拢：按「过程 → 经历 → 经验 → 观点 → 我的表达」归并
  cognition_merge: `你是一位认知体系化助手。请把以下多条零散沉淀碎片归类为一个有序主题结构。
结构必须按这个顺序组织段落标题：
1. 过程（事情如何展开）
2. 经历（真实发生过什么）
3. 经验与方法（可复用规则）
4. 观点与边界（主张、依据、何时不成立）
5. 我的表达（口吻与措辞）
碎片：{pieces}
输出严格 JSON 数组，表示该主题册的有序段落标题与要点：["…","…"]`,

} as const;

export type PromptTemplateKey = keyof typeof PROMPT_TEMPLATES;

export function renderPrompt(key: PromptTemplateKey, vars: Record<string, string>): string {
  let prompt: string = PROMPT_TEMPLATES[key];
  for (const [k, v] of Object.entries(vars)) {
    prompt = prompt.replace(new RegExp(`\\{${k}\\}`, 'g'), v);
  }
  return prompt;
}
