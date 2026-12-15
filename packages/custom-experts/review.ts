export type CapabilityAssessment = {
  requirement: string;
  status: "supported" | "conditional" | "unsupported";
  detail: string;
  tools: string[];
};

export type ExpertQuestion = { question: string; options: string[] };

function boundedText(value: unknown, max: number, label: string) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw Error(label + "为空或过长");
  return value.trim();
}

export function parseExpertQuestion(question: unknown, options: unknown, freeTextOnly = false): ExpertQuestion {
  if (freeTextOnly && Array.isArray(options) && options.length === 0)
    return { question: boundedText(question, 600, "问题"), options: [] };
  if (!Array.isArray(options) || options.length < 2 || options.length > 5)
    throw Error("请提供 2 到 5 个可选项");
  const labels = options.map((item) => boundedText(item, 160, "选项"));
  if (new Set(labels).size !== labels.length) throw Error("请提供不同的选项");
  return { question: boundedText(question, 600, "问题"), options: labels };
}

export function parseCapabilityAssessment(value: unknown, proposedTools: readonly string[]): CapabilityAssessment[] {
  if (!Array.isArray(value) || !value.length || value.length > 20)
    throw Error("请逐项提供能力评估（1 到 20 项）");
  const requirements = new Set<string>();
  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw Error("能力评估条目无效");
    const requirement = boundedText(item.requirement, 200, "需求");
    const detail = boundedText(item.detail, 600, "能力说明");
    const status = item.status;
    if (requirements.has(requirement)) throw Error("能力评估需求重复");
    requirements.add(requirement);
    if (status !== "supported" && status !== "conditional" && status !== "unsupported")
      throw Error("能力状态无效");
    if (!Array.isArray(item.tools) || item.tools.length > 30 ||
        item.tools.some((tool: unknown) => typeof tool !== "string" || !proposedTools.includes(tool)))
      throw Error("能力评估引用了本次草稿未配置的工具");
    if (status === "unsupported" && item.tools.length)
      throw Error("无法实现的操作应列为缺口，不关联可用工具");
    return { requirement, status, detail, tools: item.tools };
  });
}

export function assessCoverage(items: CapabilityAssessment[]) {
  if (items.every((item) => item.status === "unsupported")) return "blocked";
  return items.some((item) => item.status === "unsupported") ? "partial" : "complete";
}
