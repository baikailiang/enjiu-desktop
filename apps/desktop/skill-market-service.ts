export interface SkillMarketItem {
  id: number;
  slug: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  latest_version: string;
  install_count: number;
  publisher_name: string;
  source?: string;
  source_school_code?: string;
  source_school_name?: string;
  status: string;
  updated_at?: string;
}

export interface SkillMarketVersion {
  semver: string;
  sha256: string;
  fingerprint: string;
  size: number;
  file_count: number;
  prompt_chars: number;
  changelog: string;
  published_at?: string;
  allowed_tools: string[];
}

export interface SkillMarketDetail extends SkillMarketItem {
  versions: SkillMarketVersion[];
}

export interface SkillMarketList {
  items: SkillMarketItem[];
  total: number;
  page: number;
  page_size: number;
  categories?: string[];
}

export interface SkillMarketConfig {
  catalog: { max_description: number; max_total: number };
  disabled: string[];
  approval_rules: Record<string, unknown>;
}

type Request = <T>(path: string, init?: RequestInit) => Promise<T>;
type Binary = (path: string) => Promise<{ bytes: Uint8Array; type: string }>;

const SLUG_RE = /^[a-z][a-z0-9-]{2,48}$/;

function slug(value: string) {
  const text = String(value || "").trim();
  if (!SLUG_RE.test(text) || text.endsWith("-")) throw Error("技能标识无效");
  return text;
}

export function createSkillMarketService(options: { request: Request; binary: Binary }) {
  const base = "/skill-market";
  return {
    list(params: { q?: string; category?: string; sort?: string; page?: number; page_size?: number } = {}) {
      const search = new URLSearchParams();
      if (params.q?.trim()) search.set("q", params.q.trim().slice(0, 100));
      if (params.category) search.set("category", params.category.slice(0, 40));
      search.set("sort", ["updated", "installs", "name"].includes(params.sort ?? "") ? params.sort! : "updated");
      search.set("page", String(Math.max(1, Math.min(1000, Math.trunc(params.page ?? 1)))));
      search.set("page_size", String(Math.max(1, Math.min(50, Math.trunc(params.page_size ?? 20)))));
      return options.request<SkillMarketList>(base + "?" + search.toString());
    },
    detail(value: string) {
      return options.request<SkillMarketDetail>(base + "/items/" + slug(value));
    },
    download(value: string, version = "") {
      const search = version ? "?version=" + encodeURIComponent(version.slice(0, 32)) : "";
      return options.binary(base + "/bundles/" + slug(value) + "/download" + search);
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
    config() {
      return options.request<SkillMarketConfig>(base + "/config");
    },
  };
}

export type SkillMarketService = ReturnType<typeof createSkillMarketService>;