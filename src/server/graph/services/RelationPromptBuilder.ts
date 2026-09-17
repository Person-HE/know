// src/server/graph/services/RelationPromptBuilder.ts

/** 关系抽取 LLM 提示词构建器 */
export class RelationPromptBuilder {
  /**
   * 构建双文档关系判断 prompt。
   * system: 角色设定 + 输出格式约束
   * user: 双文档摘要 + 要求判定
   */
  public static buildRelationJudgmentPrompt(
    snippetA: string,
    snippetB: string,
    fileNameA: string,
    fileNameB: string,
  ): { system: string; user: string } {
    const system = [
      '你是学术文献关系分析助手。给定两篇文档的摘要，判断它们之间是否存在明确的学术关系。',
      '可选关系类型：cites(引用)、extends(延续)、contrasts(对比)、supports(佐证)、prerequisite(前置)、same_topic(同主题)、data_source(数据来源)、related(相关)。',
      '输出要求：严格返回 JSON，格式为 {"relationType": "关系类型或null", "confidence": 0~1浮点数, "description": "一句话中文描述"}。',
      '如果两篇文档之间没有明确关系，relationType 设为 null，confidence 设为 0。',
      'confidence 表示你对该判断的确信度，0.5 以下的判断视为无关系。',
    ].join('\n');

    const user = [
      `文档A（${fileNameA}）：`,
      snippetA.slice(0, 2000),
      '',
      `文档B（${fileNameB}）：`,
      snippetB.slice(0, 2000),
      '',
      '请判断这两篇文档之间的关系，返回 JSON。',
    ].join('\n');

    return { system, user };
  }
}
