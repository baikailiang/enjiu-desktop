import type { CapabilityIntent, ConnectorDraftInput } from "../../packages/contracts";

export function connectorDraftFromMessage(message: string, intent?: CapabilityIntent): ConnectorDraftInput {
  const addresses = new Set<string>();
  for (const match of message.matchAll(/https?:\/\/[^\s<>"'`「」『』“”‘’（）。，；、！？【】]+/gi)) {
    const candidate = match[0].replace(/[.,;!)]+$/, "");
    try {
      const url = new URL(candidate);
      if (!url.username && !url.password && !url.search && !url.hash) addresses.add(url.href);
    } catch {}
  }
  const quotedName = message.match(/[「『“"]([^」』”"\n]{1,120})[」』”"]\s*(?:MCP\s*)?连接器/i)?.[1];
  const inferredName = message.match(/(?:创建|新建|添加|做|加成)(?:一个)?\s*([^，。！？\s/:「」“”]{1,60})\s*连接器/u)?.[1]
    ?.replace(/^一个$/u, "");
  const purpose = message.match(/(?:用于|用来|我想用它|只需要它)\s*([^。；！？\n]{1,120})/u)?.[1];
  const editableText = (value = "") => /https?:\/\/|(?:API\s*Key|令牌|密码|token)\s*[:：=]|\[已隐藏\]/i.test(value) ? "" : value.trim();
  return {
    displayName: editableText(quotedName || inferredName || intent?.connectorName).slice(0, 120),
    description: editableText(purpose ?? intent?.connectorPurpose).slice(0, 500),
    mcpUrl: addresses.size === 1 ? [...addresses][0] : "",
    authType: /\b(?:Bearer|api\s*key)\b/i.test(message) ? "api-key" : "none",
    apiKeyHeader: "Authorization",
  };
}
