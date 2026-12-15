import type {
  CapabilityIntent,
  CapabilityIntentAction,
  CapabilityIntentDraft,
  CapabilityIntentKind,
  Settings,
} from "../../packages/contracts";
import {
  activeProvider,
  providerMeta,
  providerSettings,
} from "../../packages/model-providers";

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

const SYSTEM_PROMPT = `你是桌面工作台的消息意图分类器。用户可能从「新建聊天」「新建任务」「创建专家」「创建技能」「创建连接器」任一入口输入，但入口不代表意图；只根据本次输入和上下文判断这条消息该走哪条流程。

可选 action：
- normal：普通问答或执行任务（写 Word、整理记录、总结、咨询怎么做、使用已有连接器查数据等）。
- create：开始创建专家 / 技能 / 连接器（把一套方法保存成技能、把 MCP 地址加成连接器、新建一个专家等）。
- continue：在当前草稿上继续修改（改名称、改规则、补充指令等）。
- trial：对当前草稿试运行。
- enable：安装或启用当前草稿。
- clarify：无法确定要创建哪种能力时询问用户要创建哪一类。创建对象明确时，缺少配置细节交给创建助手追问。

kind 只在 create 时给出：expert / skill / connector。

判定要点：
1. 出现 Word、PPT、表格、报告、总结、整理、翻译、润色等交付物，且不是在建草稿，一律 normal。
2. 当前已有草稿时，只有明确指向草稿本身（这个、刚才、名称、简介、指令、改成、补充、继续）才判 continue；明确说试运行判 trial；明确说启用/安装判 enable。
3. 只看创建动作的对象。专家可以引用技能或连接器，也可以声明不需要它们。只有创建对象本身有多种候选且无法确定时才判 clarify。
4. 不要因为入口是「创建专家」就判 create。
5. 创建连接器时，如用户明确给了名称或用途，用 connectorName、connectorPurpose 分别摘取原文。不要返回凭据或地址，也不要补造配置。

只输出一个 JSON 对象，不要 markdown、不要解释：
{"action":"normal|create|continue|trial|enable|clarify","kind":"expert|skill|connector","confidence":0.0,"question":"需要澄清时的一个具体问题","connectorName":"用户给出的名称","connectorPurpose":"用户给出的用途"}`;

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
  return { action, ...(kind ? { kind } : {}), confidence, ...(question ? { question } : {}),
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
  if (asking) return { action: "normal", confidence: 0.65 };

  if (draft) {
    if (trial && !normalTask) return { action: "trial", confidence: 0.75 };
    if (enable && !normalTask) return { action: "enable", confidence: 0.75 };
    if (draftField && !normalTask) return { action: "continue", confidence: 0.7 };
    // 草稿里说 Word/整理记录：走普通任务，草稿保留。
    if (normalTask) return { action: "normal", confidence: 0.8 };
  }

  if (createVerb && kinds.length === 1 && !normalTask)
    return { action: "create", kind: kinds[0], confidence: 0.7 };
  if (createVerb && kinds.length > 1)
    return {
      action: "clarify",
      confidence: 0.5,
      question: clarificationQuestion,
    };
  return { action: "normal", confidence: 0.55 };
}

function contextText(
  message: string,
  recent: Array<{ role: "user" | "assistant"; text: string }>,
  draft?: CapabilityIntentDraft,
) {
  const lines = [
    "最近对话（只含用户输入，最多 4 条）：",
    ...(recent.length
      ? recent.slice(-4).map((item, index) => `${index + 1}. ${item.text.slice(0, 500)}`)
      : ["（无）"]),
    "",
    draft
      ? `当前草稿：${draft.kind === "skill" ? "技能" : "专家"}「${draft.name || "未命名"}」，` +
        `${draft.enabled ? "已启用" : "未启用"}；简介：${draft.description.slice(0, 200) || "（空）"}；` +
        `指令摘要：${draft.instructions.slice(0, 400) || "（空）"}`
      : "当前草稿：无",
    "",
    "本次输入：",
    message.slice(0, 4000),
  ];
  return lines.join("\n");
}

export async function classifyCapabilityIntent(options: {
  message: string;
  recent?: Array<{ role: "user" | "assistant"; text: string }>;
  draft?: CapabilityIntentDraft;
  settings: Settings;
  signal?: AbortSignal;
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
  options.signal?.addEventListener("abort", abort, { once: true });
  try {
    const response = await fetch(base + "/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + apiKey,
      },
      body: JSON.stringify({
        model: options.settings.model || providerMeta(provider).defaultModel,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: contextText(draftText, options.recent ?? [], options.draft),
          },
        ],
        temperature: 0,
        max_tokens: 220,
      }),
      signal: controller.signal,
    });
    if (!response.ok) return fallback();
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = payload.choices?.[0]?.message?.content ?? "";
    const parsed = jsonObject(content);
    const intent = parsed && normalize(parsed, draftText);
    if (explicit) return intent?.kind === "connector"
      ? { ...explicit, connectorName: intent.connectorName, connectorPurpose: intent.connectorPurpose } : explicit;
    return intent || fallback();
  } catch {
    return fallback();
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
  }
}
