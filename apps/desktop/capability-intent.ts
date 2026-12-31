import type {
  CapabilityIntent,
  CapabilityIntentAction,
  CapabilityIntentDraft,
  CapabilityIntentKind,
  Settings,
  UsageOutcome,
} from "../../packages/contracts";
import {
  activeProvider,
  providerMeta,
  providerSettings,
} from "../../packages/model-providers";
import { compatibleTokenUsage } from "../../packages/agent-engine/usage-events";
import { normalizeDeliveryIntent } from "../../packages/agent-engine/delivery-policy";

const ACTIONS = new Set<CapabilityIntentAction>([
  "normal",
  "create",
  "continue",
  "trial",
  "enable",
  "clarify",
]);
const KINDS = new Set<CapabilityIntentKind>(["expert", "skill", "connector"]);
const creationKinds = { 专家: "expert", 技能: "skill", 连接器: "connector" } as const;
const clarificationQuestion = "你想创建的是专家、技能，还是连接器？";

// 识别创建动作的对象。后续说明里提到的技能、连接器等是配置内容。
const leadingCreation = /^(?:请[，, ]*)?(?:(?:帮我|为我|给我|我想要?|我需要|请你)\s*)?(?:创建|新建|新增|做|生成)\s*/u;
const creationTarget = /^[^，,。！？.!?；;：:\n]{0,80}?(专家|技能|连接器)[」』”’"']*\s*(?=$|[，,。.!！？?；;：:]|能|可以|用于|负责|帮我|名称|简介|或|还是|和|与|以及|及|跟|、)/u;
const creationConjunction = /^(?:或者?|还是|和|与|以及|及|跟|、)\s*/u;
const followingCreation = /[。！？.!?，,；;\n]\s*(?:(?:并|再|还|或|也|另外|同时|顺便|分别)\s*)*(?:(?:请|帮我|为我|给我)\s*)?(?:创建|新建|新增)\s*[^。！？.!?，,；;\n]{0,80}(?:专家|技能|连接器)/u;

function explicitCreationIntent(message: string): CapabilityIntent | undefined {
  const command = leadingCreation.exec(message);
  if (!command) return;
  const object = message.slice(command[0].length);
  const target = creationTarget.exec(object);
  if (!target) return;
  const label = target[1] as keyof typeof creationKinds;
  let remaining = object.slice(target[0].length);
  for (let conjunction = creationConjunction.exec(remaining); conjunction; conjunction = creationConjunction.exec(remaining)) {
    const next = creationTarget.exec(remaining.slice(conjunction[0].length));
    if (!next) return;
    if (next[1] !== label) return { action: "clarify", confidence: 0.5, question: clarificationQuestion };
    remaining = remaining.slice(conjunction[0].length + next[0].length);
  }
  // 遇到另一条明确创建命令，交给通用判断处理整条消息。
  if (followingCreation.test(remaining)) return;
  return { action: "create", kind: creationKinds[label], confidence: 0.75 };
}

/** 只列 OpenAI 兼容的服务商；Anthropic / Google 走本地兜底，避免维护两套协议。 */
const OPENAI_COMPATIBLE_BASE: Record<string, string> = {
  "deepseek-official": "https://api.deepseek.com",
  openai: "https://api.openai.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  zai: "https://open.bigmodel.cn/api/paas/v4",
  moonshotai: "https://api.moonshot.cn/v1",
  minimax: "https://api.minimaxi.com/v1",
  xai: "https://api.x.ai/v1",
};

const SYSTEM_PROMPT = `你是桌面工作台的消息意图分类器。只根据本次输入、历史和最近产物判断流程与交付方式，入口不代表意图。
action：
- normal：普通问答或执行任务（写文档、整理、总结、咨询、使用已有能力）。
- create：创建专家 / 技能 / 连接器。
- continue：修改当前草稿。
- trial：试运行当前草稿。
- enable：安装或启用当前草稿。
- clarify：无法确定创建哪类能力时提问。
kind 仅 create 时给出：expert / skill / connector。
delivery 仅在 action=normal 时给出：
- mode："chat" 表示普通问答、咨询、解释或用户明确要求只在聊天中回复；"document" 表示方案、报告、总结、会议纪要、计划、说明、调研等普通文本交付；"specialized" 表示需要 Excel/CSV/PPT 等专用结构化格式；"edit" 表示修改已有文件；"auto" 表示无法判断交付方式。
- formats：只有用户本轮或上下文明确指定格式时才填写，可选 md/docx/pdf/xlsx/csv/pptx；未指定时省略。需要同时交付多个版本时列出多个格式（如 Markdown 和 Word）。
- explicitFormat：用户明确指定了至少一个文件格式时为 true。
- useTemplate：用户明确要求使用文档模板时为 true。
规则：出现 Word/PPT/表格/报告/总结/整理/翻译/润色等交付物且不在建草稿时一律 normal；已有草稿时只有明确指向草稿本身（这个、刚才、名称、简介、指令、改成、补充、继续）才判 continue，明确试运行判 trial，明确启用/安装判 enable；专家可引用技能或连接器，只有创建对象本身有多个候选且无法确定才 clarify；创建连接器时从原文摘取 connectorName、connectorPurpose，不返回凭据或地址；创建能力时不要输出 delivery，描述未来能力格式不代表本轮生成文件。
只输出一个 JSON 对象：
{"action":"normal|create|continue|trial|enable|clarify","kind":"expert|skill|connector","confidence":0.0,"question":"澄清问题","connectorName":"原文名称","connectorPurpose":"原文用途","delivery":{"mode":"chat|document|specialized|edit|auto","formats":["md"],"explicitFormat":false,"useTemplate":false}}`;

function text(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function jsonObject(raw: string): Record<string, unknown> | undefined {
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    const value = JSON.parse(cleaned.slice(start, end + 1));
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function normalize(value: Record<string, unknown>, message: string): CapabilityIntent | undefined {
  const action = text(value.action, 20) as CapabilityIntentAction;
  if (!ACTIONS.has(action)) return undefined;
  const rawKind = text(value.kind, 20) as CapabilityIntentKind;
  const kind = action === "create" && KINDS.has(rawKind) ? rawKind : undefined;
  if (action === "create" && !kind) return undefined;
  const confidence =
    typeof value.confidence === "number" && Number.isFinite(value.confidence)
      ? Math.min(1, Math.max(0, value.confidence))
      : 0.6;
  const question = text(value.question, 200);
  if (action === "clarify" && !question)
    return {
      action,
      confidence,
      question: clarificationQuestion,
    };
  const hint = (value: unknown, limit: number) => {
    const candidate = text(value, limit);
    return candidate && message.includes(candidate) ? candidate : undefined;
  };
  const delivery = action === "normal"
    ? normalizeDeliveryIntent(value.delivery) ?? { mode: "auto" as const }
    : undefined;
  return { action, ...(kind ? { kind } : {}), confidence, ...(question ? { question } : {}),
    ...(delivery ? { delivery } : {}),
    ...(kind === "connector" ? {
      connectorName: hint(value.connectorName, 120),
      connectorPurpose: hint(value.connectorPurpose, 500),
    } : {}) };
}

/**
 * 无模型 / 模型不可用时的确定性兜底。
 * 只处理高置信场景，其余交给 normal，避免误建草稿。
 */
export function heuristicCapabilityIntent(
  message: string,
  draft?: CapabilityIntentDraft,
): CapabilityIntent {
  const value = message.trim();
  const explicit = explicitCreationIntent(value);
  if (explicit) return explicit;
  const normalTask =
    /(word|docx|ppt|pptx|excel|xlsx|表格|文档|报告|总结|整理|翻译|润色|写一份|写个|生成一份|列个|列出)/i.test(
      value,
    );
  const draftField =
    /(名称|名字|简介|描述|指令|规则|改成|改为|补充|继续|这个草稿|这份草稿)/.test(value);
  const trial = /(试运行|试一下|跑一下|测试一下|验证一下)/.test(value);
  const enable = /(启用|安装|确认|上线|保存启用)/.test(value);
  const asking =
    /^(?:请问|怎么|如何|怎样|能否|可不可以|是否可以)/.test(value) ||
    /(怎么|如何|怎样)(?:创建|新建|做|接入|配置|使用|安装)/.test(value);
  const createVerb = /(创建|新建|新增|做成|做成一个|保存成|保存为|封装|沉淀|转成|配置成|加成|接入)/.test(value);
  const expert = /专家/.test(value);
  const skill = /技能/.test(value);
  const connector = /连接器|mcp/i.test(value);
  const kinds = [expert && "expert", skill && "skill", connector && "connector"].filter(
    (item): item is CapabilityIntentKind => Boolean(item),
  );
  if (asking) return { action: "normal", confidence: 0.65, delivery: { mode: "auto" } };

  if (draft) {
    if (trial && !normalTask) return { action: "trial", confidence: 0.75 };
    if (enable && !normalTask) return { action: "enable", confidence: 0.75 };
    if (draftField && !normalTask) return { action: "continue", confidence: 0.7 };
    // 草稿里说 Word/整理记录：走普通任务，草稿保留。
    if (normalTask) return { action: "normal", confidence: 0.8, delivery: { mode: "auto" } };
  }

  if (createVerb && kinds.length === 1 && !normalTask)
    return { action: "create", kind: kinds[0], confidence: 0.7 };
  if (createVerb && kinds.length > 1)
    return {
      action: "clarify",
      confidence: 0.5,
      question: clarificationQuestion,
    };
  return { action: "normal", confidence: 0.55, delivery: { mode: "auto" } };
}

function contextText(
  message: string,
  recent: Array<{ role: "user" | "assistant"; text: string }>,
  draft?: CapabilityIntentDraft,
  recentArtifacts?: Array<{ title: string; format: string }>,
) {
  const lines = [
    "最近对话（只含用户输入，最多 3 条）：",
    ...(recent.length
      ? recent.slice(-3).map((item, index) => `${index + 1}. ${item.text.slice(0, 300)}`)
      : ["（无）"]),
    "",
    draft
      ? `当前草稿：${draft.kind === "skill" ? "技能" : "专家"}「${draft.name || "未命名"}」，` +
        `${draft.enabled ? "已启用" : "未启用"}；简介：${draft.description.slice(0, 160) || "（空）"}；` +
        `指令摘要：${draft.instructions.slice(0, 300) || "（空）"}`
      : "当前草稿：无",
    ...(recentArtifacts?.length
      ? ["", "最近产物：", ...recentArtifacts.slice(-5).map((item, index) =>
          `${index + 1}. ${item.title.slice(0, 80)}（${item.format}）`)]
      : []),
    "",
    "本次输入：",
    message.slice(0, 3000),
  ];
  return lines.join("\n");
}

export async function classifyCapabilityIntent(options: {
  message: string;
  recent?: Array<{ role: "user" | "assistant"; text: string }>;
  recentArtifacts?: Array<{ title: string; format: string }>;
  draft?: CapabilityIntentDraft;
  settings: Settings;
  /** 可选的轻量分类模型；留空沿用 settings.model。 */
  model?: string;
  signal?: AbortSignal;
  onUsage?: (entry: { provider: string; model: string; usage: unknown; outcome: UsageOutcome }) => void;
}): Promise<CapabilityIntent> {
  const message = options.message.trim();
  if (!message) return { action: "normal", confidence: 1 };
  const explicit = explicitCreationIntent(message);
  if (explicit && explicit.kind !== "connector") return explicit;
  const fallback = () => explicit ?? heuristicCapabilityIntent(message, options.draft);
  const provider = activeProvider(options.settings);
  const connection = providerSettings(options.settings);
  const apiKey = (connection.apiKey ?? "").trim();
  const base = (
    (connection.baseURL ?? "").trim() ||
    OPENAI_COMPATIBLE_BASE[provider] ||
    ""
  ).replace(/\/+$/, "");
  if (!apiKey || !base) return fallback();
  const draftText = /连接器|\bMCP\b/i.test(message)
    ? message.replace(/https?:\/\/[^\s<>"'`「」『』“”‘’（）。，；、！？【】]+/gi, "[MCP 地址]")
    : message;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  const abort = () => controller.abort();
  const model = options.model?.trim() || options.settings.model || providerMeta(provider).defaultModel;
  let usage: unknown;
  let outcome: UsageOutcome = "failed";
  options.signal?.addEventListener("abort", abort, { once: true });
  try {
    const response = await fetch(base + "/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + apiKey,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: contextText(draftText, options.recent ?? [], options.draft, options.recentArtifacts),
          },
        ],
        temperature: 0,
        max_tokens: 420,
      }),
      signal: controller.signal,
    });
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: unknown;
    };
    usage = compatibleTokenUsage(payload?.usage);
    if (!response.ok) return fallback();
    outcome = "completed";
    const content = payload.choices?.[0]?.message?.content ?? "";
    const parsed = jsonObject(content);
    const intent = parsed && normalize(parsed, draftText);
    if (explicit) return intent?.kind === "connector"
      ? { ...explicit, connectorName: intent.connectorName, connectorPurpose: intent.connectorPurpose } : explicit;
    return intent || fallback();
  } catch {
    if (controller.signal.aborted) outcome = "interrupted";
    return fallback();
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
    options.onUsage?.({ provider, model, usage, outcome });
  }
}
