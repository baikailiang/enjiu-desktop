export interface ConnectorMarketItem {
  id: number;
  slug: string;
  name: string;
  display_name: string;
  description: string;
  category: string;
  tags: string[];
  visibility: string;
  status: string;
  latest_version: string;
  install_count: number;
  publisher_name: string;
  source?: string;
  source_school_code?: string;
  source_school_name?: string;
  updated_at?: string;
}

export interface ConnectorMarketVersion {
  semver: string;
  sha256: string;
  fingerprint: string;
  size: number;
  file_count: number;
  mcp_url: string;
  auth: Record<string, unknown>;
  changelog: string;
  published_at?: string;
}

export interface ConnectorMarketDetail extends ConnectorMarketItem {
  versions: ConnectorMarketVersion[];
}

export interface ConnectorMarketList {
  items: ConnectorMarketItem[];
  total: number;
  page: number;
  page_size: number;
}

export interface ConnectorMarketConfig {
  disabled: string[];
  approval_rules: Record<string, unknown>;
}

export interface ConnectorOAuthAttempt {
  status: "pending" | "completed" | "failed" | "expired" | "cancelled";
  access_token?: string;
  expires_at?: number;
  account?: string;
  scopes?: string[];
}

type Request = <T>(path: string, init?: RequestInit) => Promise<T>;
type Binary = (path: string) => Promise<{ bytes: Uint8Array; type: string }>;

const SLUG_RE = /^[a-z][a-z0-9-]{2,48}$/;

function slug(value: string) {
  const text = String(value || "").trim();
  if (!SLUG_RE.test(text) || text.endsWith("-")) throw Error("连接器标识无效");
  return text;
}

function expireAt(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(value) ? value + "Z" : value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

export function createConnectorMarketService(options: { request: Request; binary: Binary }) {
  const base = "/connector-market";
  return {
    list(params: {
      q?: string;
      category?: string;
      sort?: string;
      page?: number;
      page_size?: number;
    } = {}) {
      const search = new URLSearchParams();
      if (params.q?.trim()) search.set("q", params.q.trim().slice(0, 100));
      if (params.category) search.set("category", params.category.slice(0, 40));
      search.set(
        "sort",
        ["updated", "installs", "name"].includes(params.sort ?? "")
          ? params.sort!
          : "updated",
      );
      search.set("page", String(Math.max(1, Math.min(1000, Math.trunc(params.page ?? 1)))));
      search.set(
        "page_size",
        String(Math.max(1, Math.min(50, Math.trunc(params.page_size ?? 20)))),
      );
      return options.request<ConnectorMarketList>(base + "?" + search.toString());
    },
    detail(value: string) {
      return options.request<ConnectorMarketDetail>(base + "/items/" + slug(value));
    },
    download(value: string, version = "") {
      const search = version
        ? "?version=" + encodeURIComponent(version.slice(0, 32))
        : "";
      return options.binary(base + "/bundles/" + slug(value) + "/download" + search);
    },
    config() {
      return options.request<ConnectorMarketConfig>(base + "/config");
    },
    oauthStart(value: string) {
      return options.request<{ id: string; url: string }>(base + "/oauth/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: slug(value) }),
      });
    },
    async oauthAttempt(id: string) {
      const value = await options.request<ConnectorOAuthAttempt & { expires_at?: unknown }>(
        base + "/oauth/attempts/" + encodeURIComponent(id.slice(0, 80)),
      );
      return { ...value, expires_at: expireAt(value.expires_at) };
    },
    async oauthRefresh(value: string) {
      const result = await options.request<{
        access_token: string;
        expires_at?: unknown;
      }>(base + "/oauth/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: slug(value) }),
      });
      return { ...result, expires_at: expireAt(result.expires_at) };
    },
    oauthRevoke(value: string) {
      return options.request<{ revoked: boolean }>(base + "/oauth/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: slug(value) }),
      });
    },
    report(value: string, body: { version: string; deviceId: string; uninstall?: boolean }) {
      return options.request<{ slug: string; status: string; version: string }>(
        base + "/items/" + slug(value) + "/install-report",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            version: body.version,
            device_id: body.deviceId,
            uninstall: Boolean(body.uninstall),
          }),
        },
      );
    },
  };
}

export type ConnectorMarketService = ReturnType<typeof createConnectorMarketService>;
