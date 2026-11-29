import {
  Client,
  StreamableHTTPClientTransport,
  type Tool,
} from "@modelcontextprotocol/client";
import { renderConnectorHeaders, type ConnectorPlugin } from "../../packages/connector-plugins";

export interface ConnectorTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ConnectorMcpConnection {
  tools: ConnectorTool[];
  call: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<string>;
  close: () => Promise<void>;
}

function textResult(result: Awaited<ReturnType<Client["callTool"]>>) {
  const parts = Array.isArray(result.content) ? result.content : [];
  const text = parts
    .map((part) => {
      if (part && typeof part === "object" && "text" in part && typeof part.text === "string")
        return part.text;
      if (part && typeof part === "object" && "type" in part && part.type === "image")
        return "[image]";
      return JSON.stringify(part);
    })
    .join("\n")
    .trim();
  if (result.isError) throw Error((text || "连接器工具调用失败").slice(0, 4000));
  const value = text || JSON.stringify(result.structuredContent ?? "");
  return value.length > 200_000
    ? value.slice(0, 200_000) + "\n[连接器结果已截断]"
    : value;
}

export async function connectConnectorMcp(options: {
  plugin: ConnectorPlugin;
  accessToken?: string;
  apiKey?: string;
  extraHeaders?: Record<string, string>;
}): Promise<ConnectorMcpConnection> {
  const { plugin } = options;
  const authHeaders = plugin.auth.type === "none"
    ? {}
    : plugin.auth.type === "oauth"
      ? renderConnectorHeaders(plugin.auth, options.accessToken ?? "")
      : renderConnectorHeaders(plugin.auth, options.apiKey ?? "");
  const headers = {
    ...authHeaders,
    ...(options.extraHeaders ?? {}),
    "User-Agent": "enjiu-desktop/0.2.1",
  };
  const client = new Client({ name: "enjiu-desktop", version: "0.2.1" });
  const transport = new StreamableHTTPClientTransport(new URL(plugin.mcpUrl), {
    requestInit: { headers },
  });
  try {
    await client.connect(transport);
    const listed = await client.listTools();
    const tools: ConnectorTool[] = listed.tools.slice(0, 100).map((tool: Tool) => ({
      name: tool.name,
      description: (tool.description ?? "").slice(0, 4000),
      inputSchema:
        tool.inputSchema && typeof tool.inputSchema === "object"
          ? (tool.inputSchema as Record<string, unknown>)
          : { type: "object", properties: {} },
    }));
    return {
      tools,
      async call(name, args, signal) {
        const result = await client.callTool(
          { name, arguments: args },
          { signal, timeout: 120_000 },
        );
        return textResult(result);
      },
      async close() {
        await client.close().catch(() => undefined);
      },
    };
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error instanceof Error
      ? Error("连接器 MCP 连接失败：" + error.message)
      : Error("连接器 MCP 连接失败");
  }
}
