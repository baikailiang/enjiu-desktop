import type { DeliveryFormat, DeliveryIntent, DeliveryMode } from "../contracts";

const MODES = new Set<DeliveryMode>(["chat", "document", "specialized", "edit", "auto"]);
const FORMATS: DeliveryFormat[] = ["md", "docx", "pdf", "xlsx", "csv", "pptx"];
const FORMAT_SET = new Set<string>(FORMATS);

export const DELIVERY_FORMAT_LABELS: Record<DeliveryFormat, string> = {
  md: "Markdown",
  docx: "Word",
  pdf: "PDF",
  xlsx: "Excel",
  csv: "CSV",
  pptx: "PPT",
};

export const DELIVERY_FORMAT_TOOLS: Record<DeliveryFormat, string> = {
  md: "create_report",
  docx: "create_word_report",
  pdf: "create_pdf_report",
  xlsx: "create_excel_report",
  csv: "create_csv_report",
  pptx: "create_pptx_report",
};

export type DeliveryPolicySource =
  | "chat"
  | "explicit"
  | "edit"
  | "template"
  | "expert"
  | "specialized"
  | "default-markdown"
  | "auto"
  | "conflict";

export interface ResolvedDeliveryPolicy {
  mode: DeliveryMode;
  formats: DeliveryFormat[];
  explicitFormat: boolean;
  useTemplate: boolean;
  template?: string;
  source: DeliveryPolicySource;
  conflict?: string;
  requiresFile: boolean;
}

export interface DeliveryPolicyExpert {
  wordTemplate?: string | null;
  prompt?: string;
  output?: string;
  formats?: DeliveryFormat[];
}

export interface DeliveryPolicyInput {
  delivery?: DeliveryIntent;
  expert?: DeliveryPolicyExpert;
  skills?: Array<{ instructions?: string; resources?: Array<{ name?: string; kind?: string }> }>;
  previousArtifacts?: Array<{ format?: string; title?: string }>;
  availableTools?: string[];
}

function isFormat(value: unknown): value is DeliveryFormat {
  return typeof value === "string" && FORMAT_SET.has(value);
}

/** 白名单校验意图模型返回的交付信息；缺失或非法时交给 auto。 */
export function normalizeDeliveryIntent(value: unknown): DeliveryIntent | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.mode !== "string" || !MODES.has(raw.mode as DeliveryMode)) return undefined;
  const mode = raw.mode as DeliveryMode;
  const formats = Array.isArray(raw.formats)
    ? [...new Set(raw.formats.filter(isFormat))].slice(0, FORMATS.length)
    : [];
  const explicitFormat = raw.explicitFormat === true && formats.length > 0;
  const useTemplate = raw.useTemplate === true;
  return {
    mode,
    ...(formats.length && mode !== "chat" ? { formats } : {}),
    explicitFormat: mode === "chat" ? false : explicitFormat,
    ...(useTemplate ? { useTemplate: true } : {}),
  };
}

function declaredFormats(text: string | undefined): DeliveryFormat[] {
  if (!text?.trim()) return [];
  const found = new Set<DeliveryFormat>();
  const patterns: Array<[DeliveryFormat, RegExp]> = [
    ["docx", /(?:^|[^a-z])(word|docx)(?![a-z])/i],
    ["pdf", /(?:^|[^a-z])pdf(?![a-z])/i],
    ["xlsx", /(?:^|[^a-z])(excel|xlsx|xls)(?![a-z])/i],
    ["csv", /(?:^|[^a-z])csv(?![a-z])/i],
    ["pptx", /(?:^|[^a-z])(ppt|pptx)(?![a-z])/i],
    ["md", /(?:^|[^a-z])(markdown|md)(?![a-z])/i],
  ];
  const clauses = text.split(/[\n。！？!?；;]/).map(item => item.trim()).filter(Boolean);
  for (const clause of clauses) {
    if (!/(输出|交付|生成|保存|导出|结果为|格式为|格式是|格式[:：]|output|deliver)/i.test(clause)) continue;
    for (const [format, pattern] of patterns) if (pattern.test(clause)) found.add(format);
  }
  return [...found];
}

function declaredChatOnly(text: string | undefined) {
  if (!text?.trim()) return false;
  const normalized = text.replaceAll("\n", "。").replaceAll("\r", "。");
  return normalized.split(/[。！？!?；;]/).some(clause =>
    /(?:只|仅|只需要|只需)[^。]{0,12}(?:聊天|对话)[^。]{0,10}(?:回复|回答|输出)/.test(clause) ||
    /(?:不|不要|无需|不需要)[^。]{0,8}(?:生成|创建|输出)[^。]{0,6}(?:文件|文档|产物)/.test(clause));
}

function expertFormats(expert: DeliveryPolicyExpert | undefined, skills: DeliveryPolicyInput["skills"]): DeliveryFormat[] {
  if (expert?.formats?.length) return [...new Set(expert.formats.filter(isFormat))];
  const formats = new Set<DeliveryFormat>();
  for (const format of declaredFormats(expert?.output)) formats.add(format);
  for (const format of declaredFormats(expert?.prompt)) formats.add(format);
  for (const skill of skills ?? []) {
    for (const format of declaredFormats(skill.instructions)) formats.add(format);
    for (const resource of skill.resources ?? []) {
      if (resource.kind !== "docx" || !resource.name) continue;
      const text = skill.instructions ?? "";
      if (text.includes(resource.name) && /(模板|template)/i.test(text)) formats.add("docx");
    }
  }
  return [...formats];
}

/**
 * 按附件规定的优先级解析本轮交付方式：
 * 聊天 > 明确格式 > 修改原格式 > 模板 > 专家/技能要求 > 专用格式 > 默认 Markdown > 普通问答。
 */
export function resolveDeliveryPolicy(input: DeliveryPolicyInput): ResolvedDeliveryPolicy {
  const intent = normalizeDeliveryIntent(input.delivery) ?? { mode: "auto" };
  const expertTemplate = typeof input.expert?.wordTemplate === "string" && input.expert.wordTemplate.trim()
    ? input.expert.wordTemplate.trim() : undefined;
  const userFormats = intent.formats?.filter(isFormat) ?? [];

  if (intent.mode === "chat" && !userFormats.length) {
    return { mode: "chat", formats: [], explicitFormat: false, useTemplate: false, source: "chat", requiresFile: false };
  }

  if (userFormats.length && (intent.explicitFormat || intent.mode === "specialized")) {
    const templateConflict = Boolean(
      (intent.useTemplate || expertTemplate) &&
      userFormats.includes("md") && !userFormats.includes("docx"),
    );
    if (templateConflict) {
      return {
        mode: "document", formats: [], explicitFormat: true, useTemplate: true,
        ...(expertTemplate ? { template: expertTemplate } : {}),
        source: "conflict", requiresFile: true,
        conflict: "你同时要求使用 Word 模板并生成 Markdown。Word 模板的排版无法在 Markdown 中完整保留，请确认是按 Word 模板生成 .docx，还是忽略模板生成 Markdown。",
      };
    }
    const useTemplate = Boolean(intent.useTemplate || expertTemplate && userFormats.includes("docx"));
    return {
      mode: intent.mode === "specialized" ? "specialized" : "document",
      formats: userFormats,
      explicitFormat: Boolean(intent.explicitFormat),
      useTemplate,
      ...(useTemplate && expertTemplate ? { template: expertTemplate } : {}),
      source: intent.explicitFormat ? "explicit" : "specialized",
      requiresFile: true,
    };
  }

  if (intent.mode === "edit") {
    const previous = input.previousArtifacts?.find(item => isFormat(item?.format));
    if (previous) {
      return {
        mode: "edit",
        formats: [previous.format as DeliveryFormat],
        explicitFormat: false,
        useTemplate: false,
        source: "edit",
        requiresFile: true,
      };
    }
    return { mode: "auto", formats: [], explicitFormat: false, useTemplate: false, source: "auto", requiresFile: false };
  }

  if (intent.useTemplate || expertTemplate) {
    return {
      mode: "document",
      formats: ["docx"],
      explicitFormat: Boolean(intent.useTemplate),
      useTemplate: true,
      ...(expertTemplate ? { template: expertTemplate } : {}),
      source: "template",
      requiresFile: true,
    };
  }

  if (declaredChatOnly(input.expert?.prompt) ||
      (input.skills ?? []).some(skill => declaredChatOnly(skill.instructions))) {
    return { mode: "chat", formats: [], explicitFormat: false, useTemplate: false, source: "expert", requiresFile: false };
  }

  if (input.expert?.wordTemplate === null) {
    return { mode: "document", formats: ["docx"], explicitFormat: false, useTemplate: false,
      source: "expert", requiresFile: true };
  }

  const required = expertFormats(input.expert, input.skills);
  if (required.length) {
    const specialized = required.some(format => format === "xlsx" || format === "csv" || format === "pptx" || format === "pdf");
    return {
      mode: specialized ? "specialized" : "document",
      formats: required,
      explicitFormat: false,
      useTemplate: false,
      source: "expert",
      requiresFile: true,
    };
  }

  if (intent.mode === "document") {
    return {
      mode: "document",
      formats: ["md"],
      explicitFormat: false,
      useTemplate: false,
      source: "default-markdown",
      requiresFile: true,
    };
  }

  return { mode: "auto", formats: [], explicitFormat: false, useTemplate: false, source: "auto", requiresFile: false };
}

export function deliveryFormatList(formats: DeliveryFormat[]) {
  return formats.map(format => DELIVERY_FORMAT_LABELS[format]).join("、");
}

export function deliveryToolFor(format: DeliveryFormat) {
  return DELIVERY_FORMAT_TOOLS[format];
}
