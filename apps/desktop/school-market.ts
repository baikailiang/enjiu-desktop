import type { ConnectorMcpConnection } from "./connector-mcp";

export type SchoolMarketKind = "expert" | "skill" | "connector";
export type SchoolMarketAccess = {
  version: string;
  dependencies: Array<{ slug: string; version: string }>;
  knowledge_base_id: number | null;
  mode: "http" | "mcp" | null;
};

type Request = <T>(path: string, options?: RequestInit) => Promise<T>;

export function schoolMarketSlug(value: string | undefined): value is string {
  return Boolean(value && /^school-[a-f0-9]{32}$/.test(value));
}

export function createSchoolMarket(request: Request) {
  const base = "/school-market";
  return {
    access(kind: SchoolMarketKind, slug: string, version = "", signal?: AbortSignal) {
      return request<SchoolMarketAccess>(
        base + "/access/" + kind + "/" + encodeURIComponent(slug) +
        (version ? "?version=" + encodeURIComponent(version) : ""), { signal },
      );
    },
    status(items: Array<{ kind: SchoolMarketKind; slug: string; version?: string }>, signal?: AbortSignal) {
      return request<Record<string, SchoolMarketAccess | { reason: string }>>(base + "/status", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(items), signal,
      });
    },
    async knowledge(slug: string, version: string, signal: AbortSignal) {
      const result = await request<{ documents: Array<{ id: string; name: string; text: string }> }>(
        base + "/experts/" + encodeURIComponent(slug) + "/knowledge?version=" + encodeURIComponent(version),
        { signal },
      );
      return result.documents.map(doc => JSON.stringify(doc)).join("\n");
    },
    httpConnector(slug: string, version: string, meta?: { name?: string; description?: string }): ConnectorMcpConnection {
      const label = meta?.name?.trim();
      const purpose = meta?.description?.trim() || "从学校登记的只读接口查询数据";
      const description = `${label ? `【${label}】` : ""}${purpose}${/[。.!！?？]$/.test(purpose) ? "" : "。"}调用时通过 query 参数传入查询内容。`;
      return {
        tools: [{
          name: "query", title: "查询学校数据", readOnly: true, description,
          inputSchema: { type: "object", properties: { query: { type: "string" } }, additionalProperties: false },
        }],
        async call(tool, args, signal) {
          const response = await request<{ result: unknown }>(
            base + "/connectors/" + encodeURIComponent(slug) + "/call",
            { method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ tool, version, arguments: args }), signal },
          );
          return JSON.stringify(response.result).slice(0, 200_000);
        },
        async close() {},
      };
    },
  };
}
