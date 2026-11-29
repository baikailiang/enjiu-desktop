export interface ExpertMarketActionOut {
  bundle: string;
  resource_id: string;
  access_kind: string;
  allowed: boolean;
  reason: string;
  expires_at?: string;
  checked_at?: string;
}

export interface ExpertMarketVersionInfo {
  semver: string;
  sha256: string;
  fingerprint: string;
  size: number;
  file_count: number;
  prompt_chars: number;
  changelog: string;
  published_at?: string;
  permissions: {
    tools: string[];
    connectors: string[];
    limits: { timeoutSeconds?: number; maxToolCalls?: number };
  };
  skills: Array<{ id: string; name: string }>;
}

export interface ExpertMarketItemInfo {
  id: number;
  bundle: string;
  display_name: string;
  profession: string;
  description: string;
  category: string;
  tags: string[];
  resource_id: string;
  visibility: string;
  status: string;
  access_kind: string;
  latest_version: string;
  version_count: number;
  install_count: number;
  publisher_name: string;
  created_at?: string;
  updated_at?: string;
}

export interface ExpertMarketListInfo {
  items: ExpertMarketItemInfo[];
  total: number;
  page: number;
  page_size: number;
}

export interface ExpertMarketRecommendation extends ExpertMarketItemInfo {
  reason: string;
  scenario: string;
}

export interface ExpertShareCodeInfo {
  code: string;
  bundle: string;
  version: string;
  expires_at?: string;
  max_uses?: number | null;
  link: string;
}

export interface ExpertShareResolveInfo {
  code: string;
  item: ExpertMarketItemInfo;
  version: ExpertMarketVersionInfo;
  access: ExpertMarketActionOut;
}

export interface ExpertMarketDetailInfo extends ExpertMarketItemInfo {
  versions: ExpertMarketVersionInfo[];
  access: ExpertMarketActionOut;
}

type Request = <T>(path: string, init?: RequestInit) => Promise<T>;
type Binary = (path: string) => Promise<{ bytes: Uint8Array; type: string }>;

const BUNDLE_RE = /^[a-z][a-z0-9-]{2,48}$/;

function bundleId(value: string) {
  const text = String(value || "").trim();
  if (!BUNDLE_RE.test(text) || text.endsWith("-")) throw Error("专家 bundle 无效");
  return text;
}

function jsonBody(value?: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: value === undefined ? undefined : JSON.stringify(value),
  };
}

export function createExpertMarketService(options: { request: Request; binary: Binary }) {
  const base = "/expert-market";

  return {
    list(params: { q?: string; category?: string; sort?: string; page?: number; page_size?: number } = {}) {
      const search = new URLSearchParams();
      if (params.q?.trim()) search.set("q", params.q.trim().slice(0, 100));
      if (params.category) search.set("category", params.category.slice(0, 40));
      search.set("sort", ["updated", "installs", "name"].includes(params.sort ?? "") ? params.sort! : "updated");
      search.set("page", String(Math.max(1, Math.min(1000, Math.trunc(params.page ?? 1)))));
      search.set("page_size", String(Math.max(1, Math.min(50, Math.trunc(params.page_size ?? 20)))));
      return options.request<ExpertMarketListInfo>(base + "?" + search.toString());
    },
    detail(bundle: string) {
      return options.request<ExpertMarketDetailInfo>(base + "/items/" + bundleId(bundle));
    },
    authorize(bundle: string, deviceId = "") {
      return options.request<ExpertMarketActionOut>(
        base + "/items/" + bundleId(bundle) + "/authorize",
        jsonBody({ device_id: String(deviceId || "").slice(0, 64) }),
      );
    },
    download(bundle: string, version: string) {
      const search = version ? "?version=" + encodeURIComponent(version.slice(0, 32)) : "";
      return options.binary(base + "/bundles/" + bundleId(bundle) + "/download" + search);
    },
    report(
      bundle: string,
      value: { version: string; deviceId: string; uninstall?: boolean },
    ) {
      return options.request<{ bundle: string; status: string; version: string }>(
        base + "/items/" + bundleId(bundle) + "/install-report",
        jsonBody({ version: value.version, device_id: value.deviceId, uninstall: Boolean(value.uninstall) }),
      );
    },
    recommendations(scenario = "", limit = 6) {
      const search = new URLSearchParams({
        scenario: scenario.slice(0, 40),
        limit: String(Math.max(1, Math.min(20, Math.trunc(limit)))),
      });
      return options.request<{ items: ExpertMarketRecommendation[]; scenario: string }>(
        base + "/recommendations?" + search.toString(),
      );
    },
    share(bundle: string, value: { version?: string; expiresHours?: number; maxUses?: number } = {}) {
      return options.request<ExpertShareCodeInfo>(base + "/share-codes", jsonBody({
        bundle: bundleId(bundle),
        version: (value.version ?? "").slice(0, 32),
        expires_hours: Math.max(1, Math.min(720, Math.trunc(value.expiresHours ?? 168))),
        max_uses: value.maxUses,
      }));
    },
    resolveShare(code: string) {
      const clean = String(code || "").trim().toUpperCase().slice(0, 32);
      if (!/^[A-Z0-9]{4,32}$/.test(clean)) throw Error("分享码格式无效");
      return options.request<ExpertShareResolveInfo>(base + "/share-codes/" + clean);
    },
    async publish(value: {
      bundle: string;
      version: string;
      changelog: string;
      bytes: Uint8Array;
      visibility?: string;
      accessKind?: string;
    }) {
      if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(value.version)) throw Error("发布版本必须是 x.y.z");
      const form = new FormData();
      form.set("package", new Blob([value.bytes as BlobPart], { type: "application/gzip" }), value.bundle + ".tar.gz");
      form.set("changelog", value.changelog.slice(0, 2000));
      form.set("visibility", value.visibility === "public" ? "public" : "tenant");
      form.set("access_kind", ["free", "tenant", "subscription", "paid"].includes(value.accessKind ?? "")
        ? value.accessKind!
        : "free");
      return options.request<{
        item: ExpertMarketItemInfo;
        version: ExpertMarketVersionInfo & { status: string };
        created: boolean;
        repeated: boolean;
      }>(base + "/publish", { method: "POST", body: form });
    },
  };
}

export type ExpertMarketService = ReturnType<typeof createExpertMarketService>;